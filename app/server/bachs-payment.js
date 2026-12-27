import { createHmac, timingSafeEqual } from 'node:crypto';
import { money } from './firebase-payment-runtime.mjs';

function configurationError(message) {
  return Object.assign(new Error(message), { code: 'BACHS_CONFIGURATION_ERROR' });
}

export function getBachsKey() {
  const key = process.env.BACHS_API_KEY?.trim();
  if (!/^sk_(sandbox|live)_.+/.test(key || '') || !process.env.BACHS_WEBHOOK_SECRET?.trim()) {
    throw configurationError('Bachs API key and webhook signing secret are required');
  }
  if (process.env.MORPHLY_PAYMENT_MODE === 'sandbox' && !key.startsWith('sk_sandbox_')) {
    throw configurationError('Bachs sandbox requires a sandbox API key');
  }
  return key;
}

const apiBase = key => key.startsWith('sk_sandbox_') ? 'https://sandbox-api.bachs.io' : 'https://api.bachs.io';

export async function createBachsSession({ key, reference, redirectUrl, email, amount, currency, market }) {
  const sandbox = key.startsWith('sk_sandbox_');
  const success = new URL(redirectUrl);
  success.searchParams.set('tx_ref', reference);
  success.searchParams.set('status', 'successful');
  const cancel = new URL(success);
  cancel.searchParams.set('status', 'cancelled');
  const response = await fetch(new URL('/v1/checkout-sessions', apiBase(key)), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': reference,
    },
    body: JSON.stringify({
      reference,
      pricing: { price_type: 'fixed', amount: amount.toFixed(market.digits), currency },
      payment_method_types: market.bachsMethods,
      ...(email ? { customer: { email } } : {}),
      success_url: success.href,
      cancel_url: cancel.href,
    }),
  });
  if (!response.ok) throw Object.assign(new Error('Bachs checkout request failed'), { providerStatus: response.status });
  const session = await response.json();
  const url = new URL(session.checkout_url);
  const trustedOrigin = url.origin === 'https://checkout.bachs.io' ||
    (sandbox && url.origin === 'https://sandbox-checkout.bachs.io');
  if (!trustedOrigin || url.username || url.password || !url.pathname.startsWith('/c/') ||
      !session.checkout_id || session.reference !== reference || session.status !== 'open') {
    throw new Error('Invalid Bachs checkout session');
  }
  return { status: 'success', reference, checkoutId: session.checkout_id, checkoutUrl: url.href };
}

// Returns null when Bachs does not know the checkout. The API key needs the
// `payments:read` scope.
export async function getBachsSession({ key, checkoutId }) {
  const response = await fetch(new URL(`/v1/checkout-sessions/${encodeURIComponent(checkoutId)}`, apiBase(key)), {
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${key}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw Object.assign(new Error('Bachs checkout lookup failed'), { providerStatus: response.status });
  return response.json();
}

// Decides what a retrieved checkout session means for our stored checkout.
// API objects use lowercase statuses and different fee fields from webhooks.
//   { state: 'paid', chargeId, gatewayFee } | { state: 'pending' }
//   { state: 'expired' } | { state: 'review', reason }
export function evaluateBachsSession(session, checkout) {
  if (session.checkout_id !== checkout.providerCheckoutId || session.reference !== checkout.reference) {
    return { state: 'review', reason: 'checkout_mismatch' };
  }
  const charge = session.charge;
  if (charge?.status === 'succeeded') {
    const paid = matchBachsCharge(charge, checkout);
    return paid ? { state: 'paid', ...paid } : { state: 'review', reason: 'payment_mismatch' };
  }
  if (session.status === 'open' || ['created', 'processing'].includes(charge?.status)) return { state: 'pending' };
  if (['expired', 'cancelled'].includes(session.status) &&
      (!charge || ['failed', 'expired', 'cancelled'].includes(charge.status))) return { state: 'expired' };
  // Underpaid, overpaid, refunded and similar outcomes involve real money but
  // must not be credited automatically.
  return { state: 'review', reason: `charge_${charge?.status || 'missing'}` };
}

function matchBachsCharge(charge, checkout) {
  if (typeof charge.payment_id !== 'string' || !charge.payment_id || charge.currency !== checkout.currency) return null;
  try {
    const expected = money(checkout.amount);
    const amount = money(charge.amount);
    if (charge.amount_paid != null && money(charge.amount_paid) < expected) return null;
    const fee = charge.fees?.currency === checkout.currency ? money(charge.fees.amount) : 0n;
    const merchantPays = charge.fee_paid_by === 'merchant' || charge.merchant_bears_cost === true;
    if (amount !== expected && (merchantPays || amount - fee !== expected)) return null;
    return { chargeId: charge.payment_id, gatewayFee: merchantPays ? Number(fee) / 100 : 0 };
  } catch {
    return null;
  }
}

export function validBachsSignature(raw, headers, secret, now = Date.now()) {
  const v2 = headers['x-bachs-signature-v2'];
  const parts = typeof v2 === 'string' ? v2.split(',').map(part => part.trim()) : [];
  const timestamp = v2 ? parts.find(part => part.startsWith('t='))?.slice(2) : headers['x-bachs-timestamp'];
  const signatures = v2 ? parts.filter(part => part.startsWith('v1=')).map(part => part.slice(3)) : [headers['x-bachs-signature']];
  if (typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) ||
      Math.abs(now - Number(timestamp) * 1000) > 300000) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest();
  return signatures.some(signature => typeof signature === 'string' && /^[a-f\d]{64}$/i.test(signature) &&
    timingSafeEqual(Buffer.from(signature, 'hex'), expected));
}

export function matchesBachsAmount(payment, checkout) {
  if (payment.currency !== checkout.currency || typeof payment.amount !== 'string') return false;
  try {
    const charged = money(payment.amount);
    const expected = money(checkout.amount);
    if (payment.fee_bearer !== 'customer') return charged === expected;
    return payment.processing_fee_currency === checkout.currency &&
      typeof payment.processing_fee === 'string' &&
      charged - money(payment.processing_fee) === expected;
  } catch {
    return false;
  }
}
