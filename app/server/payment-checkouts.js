// @ts-nocheck
// Server-side record of every Flutterwave and Bachs checkout. Credits are granted from
// this record, never from client-supplied user, package or amount values.
import { hash } from './firebase-store.js';
import { firebaseAdmin } from './firebase-admin.js';
import { evaluateBachsSession, getBachsKey, getBachsSession } from './bachs-payment.js';
import {
  applyVerifiedFlutterwavePayment,
  extractFlutterwavePaymentContext,
  validateFlutterwaveTransaction,
  verifyFlutterwaveTransaction,
  verifyFlutterwaveTransactionByReference,
} from './flutterwave-payment.js';
import { logErrorEvent, logPaymentEvent } from '../../shared/backend-logger.js';

// Flutterwave payment links expire after 30 minutes. Anything still unpaid
// after this window has no further payment to wait for.
export const CHECKOUT_EXPIRY_MS = 35 * 60 * 1000;
// A transaction the provider still reports as pending is retried for a day.
export const PENDING_RETRY_LIMIT_MS = 24 * 60 * 60 * 1000;
// Give the browser return flow a chance to verify before the sweep does.
export const SWEEP_MIN_AGE_MS = 5 * 60 * 1000;
// Bachs checkouts are normally credited by the webhook. Bachs stops retrying a
// failed delivery after about 80 minutes, so these are also looked up directly.
const UNSETTLED_STATUSES = ['pending', 'awaiting_webhook'];
const PROVIDER_FAILED_STATES = ['failed', 'cancelled', 'canceled', 'error', 'declined'];

const recordRef = (db, reference) => db.collection('payment_checkouts').doc(hash(String(reference)));

export async function createCheckoutRecord(db, {
  reference, userId, packageId, credits, amountNGN,
  packageName = null, country = 'NG', currency = 'NGN', amount = amountNGN, rate = 1, gateway = 'flutterwave', providerCheckoutId = null,
}) {
  const now = new Date().toISOString();
  await recordRef(db, reference).create({
    reference, userId, packageId, packageName, credits, amountNGN, country, currency, amount, rate, gateway,
    status: gateway === 'bachs' ? 'awaiting_webhook' : 'pending',
    ...(providerCheckoutId ? { providerCheckoutId } : {}), created_at: now, updated_at: now,
  });
}

export async function getCheckoutRecord(db, reference) {
  const snapshot = await recordRef(db, reference).get();
  return snapshot.exists ? snapshot.data() : null;
}

export async function updateRecord(db, reference, patch) {
  await recordRef(db, reference).set({ ...patch, updated_at: new Date().toISOString() }, { merge: true });
}

// Grants a verified Bachs payment. The payment transaction deduplicates by
// reference, so the webhook and a direct lookup can safely race.
export async function creditBachsCheckout(db, checkout, { chargeId, gatewayFee = 0, rpc = (name, args) => firebaseAdmin.rpc(name, args) }) {
  const { data, error } = await rpc('apply_verified_bachs_payment', {
    p_user: checkout.userId,
    p_package: checkout.packageId,
    p_reference: checkout.reference,
    p_gateway_id: chargeId,
    p_amount: checkout.amountNGN,
    p_fee: Number((gatewayFee / checkout.rate).toFixed(2)),
    p_checkout: {
      packageName: checkout.packageName,
      amountNGN: checkout.amountNGN,
      credits: checkout.credits,
      country: checkout.country,
      currency: checkout.currency,
      amountPaid: checkout.amount,
      gatewayFee,
      rate: checkout.rate,
    },
  });
  if (error) throw error;
  const credited = { transactionId: data.transactionId, creditsAdded: data.creditsAdded, newCredits: data.newCredits };
  await updateRecord(db, checkout.reference, { status: 'credited', ...credited, amountPaid: checkout.amount, gatewayFee });
  return { ...credited, duplicate: Boolean(data.duplicate) };
}

async function settleBachsCheckout(db, record, rpc) {
  const { reference } = record;
  try {
    const session = await getBachsSession({ key: getBachsKey(), checkoutId: record.providerCheckoutId });
    const outcome = session ? evaluateBachsSession(session, record)
      : Date.now() - Date.parse(record.created_at) > PENDING_RETRY_LIMIT_MS
        ? { state: 'review', reason: 'checkout_not_found' } : { state: 'pending' };
    if (outcome.state === 'paid') {
      const credited = await creditBachsCheckout(db, record, { chargeId: outcome.chargeId, gatewayFee: outcome.gatewayFee, rpc });
      await logPaymentEvent('checkout.credited', {
        reference, userId: record.userId, duplicate: credited.duplicate, creditsAdded: credited.creditsAdded, source: 'bachs_lookup',
      });
      return { state: 'credited', ...credited };
    }
    if (outcome.state === 'expired') {
      await updateRecord(db, reference, { status: 'expired', failure_reason: 'no_payment_received' });
      return { state: 'failed', message: 'This checkout expired before a payment was made.' };
    }
    if (outcome.state === 'review') {
      // A person has to look at this one. A later valid webhook still credits it.
      await updateRecord(db, reference, { status: 'needs_review', failure_reason: outcome.reason });
      await logErrorEvent('checkout.needs_review', new Error('Bachs payment needs manual review'), { reference, reason: outcome.reason });
      return { state: 'failed', message: 'This payment needs a manual check. Contact support with your reference.' };
    }
    return { state: 'pending' };
  } catch (error) {
    // Never tell a customer who may have paid that the payment failed.
    await logErrorEvent('checkout.bachs_lookup_failed', error, { reference, providerStatus: error?.providerStatus });
    return { state: 'pending', lookupFailed: true };
  }
}

// Settles one checkout from its server-side record. Returns null when no
// record exists (checkouts created before this change), otherwise one of:
//   { state: 'credited', transactionId, creditsAdded, newCredits, duplicate }
//   { state: 'pending', providerStatus }
//   { state: 'failed', message }
export async function settleCheckout(db, reference, { secretKey, transactionId = null, expectedUserId = null, rpc }) {
  const record = await getCheckoutRecord(db, reference);
  if (!record) return null;
  if (expectedUserId && record.userId !== expectedUserId) {
    return { state: 'failed', message: 'This payment belongs to a different account.' };
  }
  if (record.status === 'credited') {
    return {
      state: 'credited', duplicate: true, transactionId: record.transactionId,
      creditsAdded: record.creditsAdded, newCredits: record.newCredits,
    };
  }

  if (record.gateway === 'bachs') return settleBachsCheckout(db, record, rpc);
  if (!secretKey) throw new Error('Flutterwave verification is unavailable');

  const verification = transactionId
    ? await verifyFlutterwaveTransaction(transactionId, secretKey)
    : await verifyFlutterwaveTransactionByReference(reference, secretKey);
  const ageMs = Date.now() - Date.parse(record.created_at);
  const verifiedReference = verification.transaction?.tx_ref || verification.transaction?.reference;
  if (verification.transaction && verifiedReference !== reference) {
    return { state: 'failed', message: 'Payment reference mismatch' };
  }

  if (!verification.isVerified) {
    const providerStatus = String(verification.transaction?.status || '').toLowerCase();
    if (PROVIDER_FAILED_STATES.includes(providerStatus)) {
      await updateRecord(db, reference, { status: 'failed', failure_reason: providerStatus });
      return { state: 'failed', message: 'Payment was not completed. No credits were added.' };
    }
    if (!providerStatus && ageMs > CHECKOUT_EXPIRY_MS) {
      await updateRecord(db, reference, { status: 'expired', failure_reason: 'no_payment_received' });
      return { state: 'failed', message: 'This checkout expired before a payment was made.' };
    }
    if (ageMs > PENDING_RETRY_LIMIT_MS) {
      await updateRecord(db, reference, { status: 'expired', failure_reason: 'still_pending_after_24h' });
      return { state: 'failed', message: 'This payment is still unconfirmed. Contact support with your reference.' };
    }
    return { state: 'pending', providerStatus };
  }

  const paymentContext = extractFlutterwavePaymentContext(verification.transaction, {
    reference,
    userId: record.userId,
    packageId: record.packageId,
    credits: record.credits,
  });
  if (paymentContext.userId !== record.userId || paymentContext.packageId !== record.packageId) {
    await updateRecord(db, reference, { status: 'failed', failure_reason: 'checkout_mismatch' });
    return { state: 'failed', message: 'Verified payment does not match the Morphly checkout.' };
  }
  const validation = validateFlutterwaveTransaction(verification.transaction, reference, record);
  if (!validation.ok) {
    await updateRecord(db, reference, { status: 'failed', failure_reason: validation.message });
    return { state: 'failed', message: validation.message };
  }

  const providerTransactionId = verification.transaction?.id || transactionId;
  const gatewayFee = Number(verification.transaction?.app_fee || 0);
  const gatewayFeeNGN = Number((gatewayFee / (record.rate ?? 1)).toFixed(2));
  const result = await applyVerifiedFlutterwavePayment({
    reference: validation.reference,
    userId: record.userId,
    packageId: record.packageId,
    transactionId: providerTransactionId,
    amountPaidNGN: validation.amountPaidNGN,
    gatewayFeeNGN,
    checkout: record.packageName ? {
      packageName: record.packageName, credits: record.credits, amountNGN: record.amountNGN,
      country: record.country, currency: record.currency, amountPaid: validation.amountPaid, gatewayFee,
      rate: record.rate,
    } : undefined,
  });

  const credited = {
    transactionId: result.transactionId || providerTransactionId,
    creditsAdded: result.creditsAdded ?? record.credits,
    newCredits: result.newCredits,
  };
  await updateRecord(db, reference, {
    status: 'credited', ...credited, amountPaid: validation.amountPaid, gatewayFee,
  });
  await logPaymentEvent('checkout.credited', {
    reference, userId: record.userId, duplicate: Boolean(result.duplicate), creditsAdded: credited.creditsAdded,
  });
  return { state: 'credited', duplicate: Boolean(result.duplicate), ...credited };
}

// Runs at checkout start for the user's own older pending checkouts, so a
// user who returns and buys again recovers any unconfirmed payment.
export async function settleUserPendingCheckouts(db, userId, { secretKey, max = 3 }) {
  const snapshots = await Promise.all(UNSETTLED_STATUSES.map(status => db.collection('payment_checkouts')
    .where('userId', '==', userId).where('status', '==', status).limit(max).get()));
  for (const doc of snapshots.flatMap(snapshot => snapshot.docs)) {
    const record = doc.data();
    if (record.gateway !== 'bachs' && !secretKey) continue;
    if (Date.now() - Date.parse(record.created_at) < SWEEP_MIN_AGE_MS) continue;
    try {
      await settleCheckout(db, record.reference, { secretKey, expectedUserId: userId });
    } catch (error) {
      await logErrorEvent('checkout.settle_failed', error, { reference: record.reference });
    }
  }
}

// Scheduled sweep: settles unconfirmed checkouts older than the minimum age,
// oldest first, until the time budget runs out. The next run takes the rest.
export async function sweepPendingCheckouts(db, { secretKey, limit = 500, budgetMs = 20000, now = Date.now(), rpc }) {
  const deadline = Date.now() + budgetMs;
  const snapshots = await Promise.all(UNSETTLED_STATUSES.map(status => db.collection('payment_checkouts')
    .where('status', '==', status).limit(limit).get()));
  const records = snapshots.flatMap(snapshot => snapshot.docs.map(doc => doc.data()))
    .filter(record => record.gateway === 'bachs' || secretKey)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const summary = { examined: 0, credited: 0, pending: 0, failed: 0, skippedRecent: 0, errors: 0, remaining: 0 };
  for (const [index, record] of records.entries()) {
    if (Date.now() >= deadline) {
      summary.remaining = records.length - index;
      break;
    }
    summary.examined++;
    if (now - Date.parse(record.created_at) < SWEEP_MIN_AGE_MS) {
      summary.skippedRecent++;
      continue;
    }
    try {
      const outcome = await settleCheckout(db, record.reference, { secretKey, rpc });
      if (outcome?.lookupFailed) summary.errors++;
      else if (outcome?.state === 'credited') summary.credited++;
      else if (outcome?.state === 'pending') summary.pending++;
      else summary.failed++;
    } catch (error) {
      summary.errors++;
      await logErrorEvent('payment-sweep.item_failed', error, { reference: record.reference });
    }
  }
  return summary;
}
