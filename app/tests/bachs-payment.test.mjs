import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { createBachsSession, matchesBachsAmount, validBachsSignature } from '../server/bachs-payment.js';

test('Bachs webhook signatures cover the original bytes and reject stale deliveries', () => {
  const timestamp = '1787654321';
  const now = Number(timestamp) * 1000;
  const raw = Buffer.from('{"type": "collection.succeeded"}');
  const secret = 'test-secret';
  const signature = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');
  const headers = { 'x-bachs-signature-v2': 't=' + timestamp + ',v1=' + '0'.repeat(64) + ',v1=' + signature };
  assert.equal(validBachsSignature(raw, headers, secret, now), true);
  assert.equal(validBachsSignature(Buffer.from(JSON.stringify(JSON.parse(raw))), headers, secret, now), false);
  assert.equal(validBachsSignature(raw, headers, secret, now + 300001), false);
  assert.equal(validBachsSignature(raw, {
    'x-bachs-timestamp': timestamp, 'x-bachs-signature': signature,
  }, secret, now), true);
});

test('Bachs checkout uses the quoted amount and opens without a connected account', async (t) => {
  const reference = 'bachs_test';
  const request = {
    key: 'sk_live_test', reference, amount: 23000, currency: 'NGN',
    redirectUrl: 'https://api.example/api/flutterwave-payment-return',
    market: { digits: 2, bachsMethods: ['NGN_CARD', 'NGN_BANK_TRANSFER'] },
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://api.bachs.io/v1/checkout-sessions');
    assert.equal(options.headers['Idempotency-Key'], reference);
    const body = JSON.parse(options.body);
    assert.deepEqual(body.pricing, { price_type: 'fixed', amount: '23000.00', currency: 'NGN' });
    assert.deepEqual(body.payment_method_types, request.market.bachsMethods);
    assert.equal(body.transfer_data, undefined);
    assert.equal(body.platform_fee, undefined);
    assert.equal(new URL(body.success_url).searchParams.get('tx_ref'), reference);
    return Response.json({ status: 'open', reference, checkout_id: 'chk_test', checkout_url: 'https://checkout.bachs.io/c/test' });
  });
  assert.equal((await createBachsSession(request)).checkoutId, 'chk_test');
});

test('Bachs compares the checkout amount after excluding a customer-paid fee', () => {
  const checkout = { amount: 100, currency: 'NGN' };
  const payment = {
    amount: '101.50', currency: 'NGN', fee_bearer: 'customer',
    processing_fee: '1.50', processing_fee_currency: 'NGN',
  };
  assert.equal(matchesBachsAmount(payment, checkout), true);
  assert.equal(matchesBachsAmount({ ...payment, amount: '101.49' }, checkout), false);
  assert.equal(matchesBachsAmount({ ...payment, amount: '102.00' }, checkout), false);
  assert.equal(matchesBachsAmount({ ...payment, processing_fee_currency: 'USD' }, checkout), false);
  assert.equal(matchesBachsAmount({ ...payment, processing_fee: '-1.50' }, checkout), false);
  assert.equal(matchesBachsAmount({ ...payment, fee_bearer: 'merchant', amount: '100.00' }, checkout), true);
});
