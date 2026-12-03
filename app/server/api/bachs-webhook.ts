// @ts-nocheck
import { firebaseAdmin, firebaseDb } from '../firebase-admin.js';
import { matchesBachsAmount, validBachsSignature } from '../bachs-payment.js';
import { getCheckoutRecord, updateRecord } from '../payment-checkouts.js';
import { logErrorEvent } from '../../../shared/backend-logger.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const secret = process.env.BACHS_WEBHOOK_SECRET?.trim();
  if (!firebaseAdmin || !secret) return res.status(503).json({ error: 'Bachs webhook is unavailable' });

  let raw = req.rawBody;
  if (raw == null && req.readable) {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    raw = Buffer.concat(chunks);
  }
  raw ??= req.body;
  const hasRawBody = typeof raw === 'string' || Buffer.isBuffer(raw);
  if (!hasRawBody || !validBachsSignature(raw, req.headers, secret)) {
    console.warn('[bachs-webhook] Signature rejected', {
      hasRawBody,
      hasV2Header: Boolean(req.headers['x-bachs-signature-v2']),
      hasSignatureHeader: Boolean(req.headers['x-bachs-signature']),
      hasTimestampHeader: Boolean(req.headers['x-bachs-timestamp']),
    });
    return res.status(401).json({ error: 'Invalid webhook signature' });
  }

  let event;
  try {
    event = JSON.parse(raw.toString());
  } catch {
    return res.status(400).json({ error: 'Invalid webhook payload' });
  }
  const payment = event?.data;
  const reference = payment?.reference;
  if (event?.type !== 'collection.succeeded' || typeof reference !== 'string' || !reference.startsWith('bachs_')) {
    return res.json({ received: true, ignored: true });
  }

  try {
    const checkout = await getCheckoutRecord(firebaseDb, reference);
    if (!checkout || checkout.gateway !== 'bachs') return res.json({ received: true, ignored: true });
    if (checkout.status === 'credited') return res.json({ received: true, duplicate: true });
    if (!checkout.providerCheckoutId || payment.checkout_id !== checkout.providerCheckoutId ||
        typeof payment.charge_id !== 'string' || !payment.charge_id ||
        payment.status !== 'SUCCEEDED' || !matchesBachsAmount(payment, checkout)) {
      await logErrorEvent('bachs-webhook.payment_mismatch', new Error('Payment does not match checkout'), { reference });
      return res.status(422).json({ error: 'Payment does not match checkout' });
    }
    const fee = payment.fee_bearer === 'merchant' && payment.processing_fee_currency === checkout.currency
      ? Number(payment.processing_fee || 0) : 0;
    const { data, error } = await firebaseAdmin.rpc('apply_verified_bachs_payment', {
      p_user: checkout.userId,
      p_package: checkout.packageId,
      p_reference: reference,
      p_gateway_id: payment.charge_id,
      p_amount: checkout.amountNGN,
      p_fee: Number((fee / checkout.rate).toFixed(2)),
      p_checkout: {
        packageName: checkout.packageName,
        amountNGN: checkout.amountNGN,
        credits: checkout.credits,
        country: checkout.country,
        currency: checkout.currency,
        amountPaid: checkout.amount,
        gatewayFee: fee,
        rate: checkout.rate,
      },
    });
    if (error) throw error;
    await updateRecord(firebaseDb, reference, {
      status: 'credited',
      transactionId: data.transactionId,
      creditsAdded: data.creditsAdded,
      newCredits: data.newCredits,
      amountPaid: checkout.amount,
      gatewayFee: fee,
    });
    return res.json({ received: true, duplicate: Boolean(data.duplicate) });
  } catch (error) {
    await logErrorEvent('bachs-webhook.fulfillment_failed', error, { reference });
    return res.status(503).json({ error: 'Payment fulfillment unavailable. Retry delivery.' });
  }
}
