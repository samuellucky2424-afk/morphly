import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateBachsSession } from '../server/bachs-payment.js';
import { createFirebaseOperations } from '../server/firebase-operations.js';
import { hash } from '../server/firebase-store.js';
import {
  createCheckoutRecord, creditBachsCheckout, getCheckoutRecord, settleCheckout, settleUserPendingCheckouts, sweepPendingCheckouts,
} from '../server/payment-checkouts.js';
import { createMemoryFirestore } from './helpers/memory-firestore.mjs';

const reference = 'bachs_order-1';
const hoursAgo = hours => new Date(Date.now() - hours * 3600000).toISOString();

function session(patch = {}, chargePatch = {}) {
  return {
    checkout_id: 'chk_1', reference, status: 'completed', payment_status: 'succeeded', amount: '23000.00', currency: 'NGN',
    charge: { payment_id: 'ch_1', status: 'succeeded', amount: '23000.00', amount_paid: '23000.00', currency: 'NGN',
      fees: { amount: '345.00', currency: 'NGN' }, fee_paid_by: 'merchant', merchant_bears_cost: true, ...chargePatch },
    ...patch,
  };
}

async function setup(t, respond, { createdAt = hoursAgo(2) } = {}) {
  const previous = { key: process.env.BACHS_API_KEY, secret: process.env.BACHS_WEBHOOK_SECRET };
  process.env.BACHS_API_KEY = 'sk_sandbox_test';
  process.env.BACHS_WEBHOOK_SECRET = 'test-secret';
  t.after(() => {
    for (const [name, value] of [['BACHS_API_KEY', previous.key], ['BACHS_WEBHOOK_SECRET', previous.secret]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(String(url));
    assert.equal(options.headers.Authorization, 'Bearer sk_sandbox_test');
    return respond();
  });
  const db = createMemoryFirestore();
  await db.collection('users').doc('user').set({ id: 'user', account_status: 'active' });
  await db.collection('wallets').doc('wallet').set({ id: 'wallet', user_id: 'user', credits: 5 });
  await createCheckoutRecord(db, { reference, userId: 'user', packageId: 'pkg', packageName: 'Basic', credits: 1000,
    amountNGN: 23000, gateway: 'bachs', providerCheckoutId: 'chk_1' });
  await db.collection('payment_checkouts').doc(hash(reference)).update({ created_at: createdAt });
  const operations = createFirebaseOperations(db, {}, {});
  const rpc = async (name, args) => {
    try { return { data: await operations.rpc(name, args), error: null }; } catch (error) { return { data: null, error }; }
  };
  const credits = async () => (await db.collection('wallets').doc('wallet').get()).data().credits;
  return { db, rpc, credits, requests, record: () => getCheckoutRecord(db, reference) };
}

test('the sweep credits a paid Bachs order whose webhook never arrived, once, without a Flutterwave key', async t => {
  const app = await setup(t, () => Response.json(session()));
  const first = await sweepPendingCheckouts(app.db, { secretKey: undefined, rpc: app.rpc });
  assert.equal(first.credited, 1);
  assert.deepEqual(app.requests, ['https://sandbox-api.bachs.io/v1/checkout-sessions/chk_1']);
  assert.equal(await app.credits(), 1005);
  assert.equal((await app.record()).status, 'credited');
  assert.equal((await sweepPendingCheckouts(app.db, { rpc: app.rpc })).examined, 0);
  assert.equal(await app.credits(), 1005);
});

test('a webhook and a direct lookup racing on one order grant credits once', async t => {
  const app = await setup(t, () => Response.json(session({}, { payment_id: 'pay_other_prefix' })));
  await Promise.all([
    creditBachsCheckout(app.db, await app.record(), { chargeId: 'ch_1', gatewayFee: 345, rpc: app.rpc }),
    settleCheckout(app.db, reference, { expectedUserId: 'user', rpc: app.rpc }),
  ]);
  assert.equal(await app.credits(), 1005);
});

test('returning from checkout confirms the payment straight away, for its owner only', async t => {
  const app = await setup(t, () => Response.json(session()));
  assert.equal((await settleCheckout(app.db, reference, { expectedUserId: 'someone-else', rpc: app.rpc })).state, 'failed');
  assert.equal(app.requests.length, 0);
  const result = await settleCheckout(app.db, reference, { expectedUserId: 'user', rpc: app.rpc });
  assert.equal(result.state, 'credited');
  assert.equal(result.creditsAdded, 1000);
});

test('a failed Bachs lookup keeps the order pending and counts as a sweep error', async t => {
  const app = await setup(t, () => new Response('{}', { status: 403 }));
  assert.equal((await settleCheckout(app.db, reference, { rpc: app.rpc })).state, 'pending');
  const summary = await sweepPendingCheckouts(app.db, { rpc: app.rpc });
  assert.equal(summary.errors, 1);
  assert.equal((await app.record()).status, 'awaiting_webhook');
  assert.equal(await app.credits(), 5);
});

test('unpaid orders expire, and mismatched payments go to review without credits', async t => {
  let body = session({ status: 'expired', payment_status: null, charge: null });
  const app = await setup(t, () => Response.json(body));
  assert.equal((await settleCheckout(app.db, reference, { rpc: app.rpc })).state, 'failed');
  assert.equal((await app.record()).status, 'expired');
  body = session({}, { amount: '100.00', amount_paid: '100.00' });
  assert.equal((await settleCheckout(app.db, reference, { rpc: app.rpc })).state, 'failed');
  assert.equal((await app.record()).status, 'needs_review');
  assert.equal(await app.credits(), 5);
});

test('starting a new purchase recovers an earlier Bachs order lookup', async t => {
  const app = await setup(t, () => Response.json(session({ status: 'expired', charge: null })));
  await settleUserPendingCheckouts(app.db, 'user', { secretKey: null });
  assert.equal((await app.record()).status, 'expired');
});

test('a sweep that runs out of time reports what is left', async t => {
  const app = await setup(t, () => assert.fail('No lookup expected'));
  const summary = await sweepPendingCheckouts(app.db, { budgetMs: 0, rpc: app.rpc });
  assert.equal(summary.remaining, 1);
});

test('Bachs session states map to safe outcomes', () => {
  const checkout = { reference, providerCheckoutId: 'chk_1', amount: 23000, currency: 'NGN' };
  const state = (patch, charge) => evaluateBachsSession(session(patch, charge), checkout).state;
  assert.deepEqual(evaluateBachsSession(session(), checkout), { state: 'paid', chargeId: 'ch_1', gatewayFee: 345 });
  // Customer-paid fee included in the charged amount.
  assert.deepEqual(evaluateBachsSession(session({}, { amount: '23345.00', amount_paid: '23345.00', fee_paid_by: null, merchant_bears_cost: false }), checkout),
    { state: 'paid', chargeId: 'ch_1', gatewayFee: 0 });
  assert.equal(state({}, { amount: '23345.00' }), 'review');
  assert.equal(state({}, { amount_paid: '22999.99' }), 'review');
  assert.equal(state({}, { currency: 'USD' }), 'review');
  assert.equal(state({ checkout_id: 'chk_2' }), 'review');
  assert.equal(state({ reference: 'bachs_other' }), 'review');
  for (const status of ['underpaid', 'overpaid', 'refunded', 'accepted']) assert.equal(state({}, { status }), 'review');
  assert.equal(state({ status: 'open', charge: null }), 'pending');
  assert.equal(state({ status: 'open' }, { status: 'failed' }), 'pending');
  assert.equal(state({ status: 'expired' }, { status: 'processing' }), 'pending');
  assert.equal(state({ status: 'cancelled' }, { status: 'cancelled' }), 'expired');
});
