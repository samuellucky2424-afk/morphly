import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Webhook } from 'svix';
import { createMemoryFirestore } from './helpers/memory-firestore.mjs';
import { FirebaseQuery, hash } from '../server/firebase-store.js';
import { collectAudience, validateAudience } from '../server/campaign-audience.js';
import { renderCampaignEmail, validateCampaignCopy } from '../server/campaign-copy.js';
import { campaignConfig, campaignRef, changeCampaign, changeTemplate, duplicateCampaign, launchCampaign, previewFingerprint, readTemplates, saveCampaign } from '../server/campaign-store.js';
import { campaignUnsubscribeUrl, recordCampaignEvent, runCampaignWorker, verifyUnsubscribe } from '../server/campaign-delivery.js';
import { createCampaignAdminHandler, createCampaignUnsubscribeHandler, createCampaignWebhookHandler, createCampaignWorkerHandler } from '../server/api/email-campaigns.js';

const now = Date.parse('2027-01-02T10:00:00Z');
const old = '2026-07-02T10:00:00Z';
const recent = '2027-01-01T10:00:00Z';
const owner = 'staff';
const env = { EMAIL_CAMPAIGNS_MODE: 'live', VERCEL_ENV: 'production', RESEND_API_KEY: 'offline-fixture',
  RESEND_FROM_EMAIL: 'Morphly <mail@example.test>', RESEND_CAMPAIGN_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 8).toString('base64')}`,
  EMAIL_CAMPAIGNS_UNSUBSCRIBE_SECRET: 'local-test-campaign-secret-0123456789', EMAIL_CAMPAIGNS_CLICK_TRACKING: 'true', EMAIL_CAMPAIGNS_OPEN_TRACKING: 'true', CRON_SECRET: 'fixture-cron' };
const draft = { name: 'Community draft', subject: 'Hello {{first_name}}', content: '<p>Hi {{first_name}}</p>', community_cta: true, community_url: 'https://t.me/morphly_test' };
const jsonResponse = () => ({ code: 200, headers: {}, status(code) { this.code = code; return this; }, setHeader(key, value) { this.headers[key] = value; },
  json(body) { this.body = body; return this; }, send(body) { this.body = body; return this; }, end() { return this; } });

function account(uid, extra = {}) {
  return { uid, email: `${uid}@example.test`, emailVerified: true, disabled: false, displayName: 'Ada Test',
    metadata: { creationTime: old, lastSignInTime: old }, ...extra };
}

async function fixture(users) {
  const db = createMemoryFirestore();
  const auth = { async listUsers() { return { users }; }, async getUser(id) { const user = users.find(row => row.uid === id); if (!user) throw Object.assign(new Error('Missing'), { code: 'auth/user-not-found' }); return user; } };
  await Promise.all(users.map(user => db.collection('users').doc(user.uid).set({ id: user.uid, account_status: 'active', username: 'ada' })));
  return { db, auth };
}

async function readyCampaign(db, auth, overrides = {}) {
  const saved = await saveCampaign(db, { ...draft, operation_id: randomUUID(), ...overrides }, owner, now);
  const review = await collectAudience(db, auth, saved.audience, { now });
  return { saved, input: { action: 'send', id: saved.id, confirmed: true, revision: saved.revision,
    operation_id: randomUUID(), audience_fingerprint: review.fingerprint, preview_fingerprint: previewFingerprint(validateCampaignCopy(saved), '', campaignConfig(env).from) } };
}

test('only verified active administrators can read or change campaign data', async () => {
  const { db, auth } = await fixture([account(owner), account('customer'), account('unverified', { emailVerified: false }), account('suspended')]);
  await db.collection('users').doc('suspended').update({ account_status: 'suspended' });
  for (const id of [owner, 'unverified', 'suspended']) await db.collection('admin_users').doc(id).set({ user_id: id, role: 'admin', is_active: true });
  const backend = { db, provider: 'firebase', campaignAuth: auth, from: name => new FirebaseQuery(db, name),
    auth: { async getUser(token) {
      const user = await auth.getUser(token);
      return { data: { user: { id: user.uid, email_confirmed_at: user.emailVerified ? old : null } } };
    } } };
  const handler = createCampaignAdminHandler({ backend, env, now: () => now });
  for (const [token, expected] of [['', 401], ['customer', 403], ['unverified', 403], ['suspended', 403], [owner, 200]]) {
    const res = jsonResponse();
    await handler({ method: 'POST', headers: { authorization: token && `Bearer ${token}` }, body: { ...draft, action: 'save', operation_id: randomUUID() } }, res);
    assert.equal(res.code, expected);
  }
  assert.equal((await db.collection('email_campaigns').get()).size, 1);
  assert.equal((await db.collection('admin_audit_logs').get()).docs[0].data().admin_user_id, owner);
});

test('campaign history status filters work while the composite Firestore index is being provisioned', async () => {
  const { db, auth } = await fixture([]);
  const collection = db.collection('email_campaigns');
  for (let i = 0; i < 42; i++) {
    const id = randomUUID();
    await collection.doc(id).set({ id, status: i % 5 === 0 ? 'scheduled' : 'draft', created_at: new Date(now + i).toISOString(), counts: {} });
  }
  const unavailableIndex = {
    startAfter() { return this; },
    limit: () => ({ get: async () => { throw Object.assign(new Error('The query requires an index'), { code: 9 }); } }),
  };
  const backend = { db: { ...db, collection: name => name === 'email_campaigns'
    ? { ...collection, where: () => ({ orderBy: () => unavailableIndex }) } : db.collection(name) }, campaignAuth: auth };
  const handler = createCampaignAdminHandler({ backend, env, now: () => now, authorize: async () => ({ user: { id: owner, email_confirmed_at: old } }) });
  const first = jsonResponse();
  await handler({ method: 'GET', query: { status: 'draft' } }, first);
  assert.equal(first.code, 200);
  assert.equal(first.body.campaigns.length, 30);
  assert.ok(first.body.campaigns.every(row => row.status === 'draft'));
  assert.ok(first.body.next);
  const second = jsonResponse();
  await handler({ method: 'GET', query: { status: 'draft', cursor: first.body.next } }, second);
  assert.equal(second.code, 200);
  assert.equal(second.body.campaigns.length, 3);
  assert.equal(second.body.next, null);
  assert.equal(new Set([...first.body.campaigns, ...second.body.campaigns].map(row => row.id)).size, 33);
});

test('segments use verified sign-in and stream records, purchases and wallet data, and exclude address duplicates and opt-outs', async () => {
  const users = [account('active', { metadata: { creationTime: recent, lastSignInTime: recent } }), account('old'), account('output'),
    account('copy', { email: 'ACTIVE@example.test' }), account('unsub'), account('suppressed'), account('invalid', { email: 'invalid' }), account('disabled', { disabled: true })];
  const { db, auth } = await fixture(users);
  await db.collection('customer_email_preferences').doc('unsub').set({ user_id: 'unsub', enabled: false });
  await db.collection('email_suppressions').doc(hash('suppressed@example.test')).set({ active: true });
  await db.collection('transactions').doc('p').set({ user_id: 'old', transaction_type: 'credit_purchase', status: 'completed' });
  await db.collection('transactions').doc('p2').set({ user_id: 'output', transaction_type: 'credit_purchase', status: 'pending' });
  await db.collection('wallets').doc('w').set({ user_id: 'old', credits: 0 });
  await db.collection('wallets').doc('w2').set({ user_id: 'output', credits: 25 });
  await db.collection('sessions').doc('s').set({ user_id: 'output', start_time: recent, output_started_epoch: Date.parse(recent) / 1000 });
  const ids = async (segment, extra) => (await collectAudience(db, auth, validateAudience({ segment, ...extra }), { now })).recipients.map(row => row.id);
  assert.deepEqual(await ids('all'), ['active', 'old', 'output']);
  assert.deepEqual(await ids('active_7'), ['active', 'output']);
  assert.deepEqual(await ids('inactive_90'), ['copy', 'old']);
  assert.deepEqual(await ids('purchased_inactive'), ['old']);
  assert.deepEqual(await ids('never_purchased'), ['active', 'output']);
  assert.deepEqual(await ids('never_streamed'), ['active', 'old']);
  assert.deepEqual(await ids('zero_credits'), ['old']);
  assert.deepEqual(await ids('unused_credits'), ['output']);
  assert.deepEqual(await ids('recent', { from: '2027-01-01', to: '2027-01-01' }), ['active']);
  assert.deepEqual(await ids('manual', { user_ids: ['unsub', 'old'] }), ['old']);
  const testMode = await collectAudience(db, auth, validateAudience(), { now, mode: 'test', allowlist: ['old@example.test'] });
  assert.equal(testMode.eligible, 1);
});

test('drafts edit with revisions, duplicates cannot resend, and built-in or custom templates stay unsent', async () => {
  const { db, auth } = await fixture([account('one')]);
  const options = { now, config: campaignConfig(env) };
  const { saved, input } = await readyCampaign(db, auth);
  const update = await saveCampaign(db, { ...saved, subject: 'Improved', revision: 1 }, owner, now);
  assert.equal(update.revision, 2);
  await assert.rejects(launchCampaign(db, auth, input, owner, options), /draft changed/i);
  await assert.rejects(launchCampaign(db, auth, { ...input, revision: 2, confirmed: false }, owner, options), /confirm/i);
  await assert.rejects(launchCampaign(db, auth, { ...input, revision: 2 }, owner, options), /reviewed email or sender changed/);
  const reviewed = { ...input, revision: 2, preview_fingerprint: previewFingerprint(validateCampaignCopy(update), '', options.config.from) };
  const launched = await launchCampaign(db, auth, reviewed, owner, options);
  assert.equal(launched.status, 'scheduled');
  assert.equal((await launchCampaign(db, auth, reviewed, owner, options)).id, saved.id);
  await assert.rejects(launchCampaign(db, auth, { ...input, revision: 2, operation_id: randomUUID() }, owner, options), /only an unsent draft/i);
  assert.equal((await duplicateCampaign(db, { id: saved.id, operation_id: randomUUID() }, owner, now)).status, 'draft');
  const [first, second] = await Promise.all([readTemplates(db, now), readTemplates(db, now)]);
  assert.equal(first.length, 9);
  assert.equal(second.find(row => row.name === 'Morphly Community Launch').subject, 'Help us build a better Morphly');
  const custom = await changeTemplate(db, { ...draft, action: 'save-template', operation_id: randomUUID() }, owner, now);
  const edited = await changeTemplate(db, { ...custom, action: 'save-template', subject: 'Changed' }, owner, now);
  assert.equal(edited.subject, 'Changed');
  assert.deepEqual(await changeTemplate(db, { id: edited.id, revision: edited.revision, action: 'delete-template' }, owner, now), { deleted: true });
});

test('scheduling waits until due, cancellation is durable, and a changed audience must be confirmed again', async () => {
  const { db, auth } = await fixture([account('one'), account('two')]);
  const { saved, input } = await readyCampaign(db, auth);
  const scheduled_at = new Date(now + 120000).toISOString();
  const config = campaignConfig(env);
  await db.collection('customer_email_preferences').doc('two').set({ user_id: 'two', enabled: false });
  await assert.rejects(launchCampaign(db, auth, input, owner, { now, config }), /membership changed/);
  const audience = await collectAudience(db, auth, saved.audience, { now });
  await launchCampaign(db, auth, { ...input, action: 'schedule', scheduled_at, audience_fingerprint: audience.fingerprint }, owner, { now, config });
  const fetchImpl = () => { throw new Error('No email should be sent'); };
  assert.equal((await runCampaignWorker(db, auth, { env, now: () => now + 60000, fetchImpl })).processed, 0);
  await changeCampaign(db, { action: 'cancel', id: saved.id }, owner, now + 65000);
  assert.equal((await runCampaignWorker(db, auth, { env, now: () => now + 180000, fetchImpl })).processed, 0);
  assert.equal((await campaignRef(db, saved.id).get()).data().status, 'cancelled');
});

test('overlapping and interrupted workers preserve personalization and idempotency and recheck opt-outs', async () => {
  const { db, auth } = await fixture([account('one'), account('skip')]);
  const { saved, input } = await readyCampaign(db, auth);
  await launchCampaign(db, auth, input, owner, { now, config: campaignConfig(env) });
  await db.collection('customer_email_preferences').doc('skip').set({ user_id: 'skip', enabled: false });
  let clock = now;
  const seen = [];
  const fetchImpl = async (url, request) => {
    assert.equal(url, 'https://api.resend.com/emails');
    seen.push({ key: request.headers['Idempotency-Key'], payload: JSON.parse(request.body) });
    assert.deepEqual(seen.at(-1).payload.to, ['one@example.test']);
    if (seen.length === 1) throw new Error('Provider accepted but response was lost');
    return Response.json({ id: 'retry-message' });
  };
  const options = { env, now: () => clock, delay: async ms => { clock += ms; }, fetchImpl };
  const runs = await Promise.all([runCampaignWorker(db, auth, options), runCampaignWorker(db, auth, options)]);
  assert.ok(runs.some(run => run.busy));
  assert.equal(seen.length, 1);
  const progress = (await campaignRef(db, saved.id).get()).data();
  assert.equal(progress.counts.skipped, 1);
  assert.equal(progress.counts.accepted, 0);
  clock += 60000;
  await runCampaignWorker(db, auth, options);
  assert.deepEqual(seen[0], seen[1]);
  const loaded = (await campaignRef(db, saved.id).get()).data();
  assert.equal(loaded.counts.accepted, 1);
  assert.equal(loaded.counts.delivered, 0);
  assert.equal(loaded.status, 'partially_failed');
});

test('permanent delivery errors and expired uncertain sends stop without contacting the provider again', async () => {
  for (const ambiguous of [false, true]) {
    const { db, auth } = await fixture([account('one')]);
    const { saved, input } = await readyCampaign(db, auth);
    await launchCampaign(db, auth, input, owner, { now, config: campaignConfig(env) });
    let time = now, requests = 0;
    const options = { env, now: () => time, delay: async ms => { time += ms; }, fetchImpl: async () => {
      requests++;
      if (ambiguous) throw new Error('Provider response timed out');
      return Response.json({ message: 'Private diagnostic' }, { status: 422 });
    } };
    await runCampaignWorker(db, auth, options);
    time += 24 * 3600000;
    await runCampaignWorker(db, auth, options);
    const campaign = (await campaignRef(db, saved.id).get()).data();
    const recipient = (await campaignRef(db, saved.id).collection('email_campaign_recipients').get()).docs[0].data();
    assert.equal(campaign.status, 'failed');
    assert.equal(campaign.counts.failed, 1);
    assert.equal(requests, 1);
    assert.match(recipient.failure, ambiguous ? /deduplication window elapsed/ : /Resend HTTP 422/);
    assert.equal(recipient.payload, null);
  }
});

test('signed, duplicated and out-of-order webhooks update counts and suppression while one-click opts out with POST only', async () => {
  const { db, auth } = await fixture([account('one')]);
  const { saved, input } = await readyCampaign(db, auth);
  await launchCampaign(db, auth, input, owner, { now, config: campaignConfig(env) });
  let clock = now;
  const address = hash('one@example.test');
  const payload = (type, extra = {}) => ({ type, created_at: new Date(now + 5000).toISOString(), data: { email_id: 'provider-1', ...extra } });
  await runCampaignWorker(db, auth, { env, now: () => clock, delay: async ms => { clock += ms; }, fetchImpl: async () => {
    await recordCampaignEvent(db, 'pre-accepted', payload('email.delivered', { tags: { morphly_campaign: saved.id, morphly_recipient: address } }), clock);
    return Response.json({ id: 'provider-1' });
  } });
  const webhook = createCampaignWebhookHandler({ db, env, now: () => clock });
  const signer = new Webhook(env.RESEND_CAMPAIGN_WEBHOOK_SECRET);
  const body = JSON.stringify(payload('email.clicked', { click: { link: draft.community_url } }));
  const date = new Date();
  const id = 'msg_click';
  const headers = { 'svix-id': id, 'svix-timestamp': String(Math.floor(date.getTime() / 1000)), 'svix-signature': signer.sign(id, date, body) };
  const forged = jsonResponse();
  await webhook({ method: 'POST', headers, rawBody: Buffer.from(body + ' ') }, forged);
  assert.equal(forged.code, 400);
  for (let i = 0; i < 2; i++) {
    const res = jsonResponse();
    await webhook({ method: 'POST', headers, rawBody: Buffer.from(body) }, res);
    assert.equal(res.code, 200);
  }
  await recordCampaignEvent(db, 'late-accepted', payload('email.sent'), clock);
  await recordCampaignEvent(db, 'hard-bounce', payload('email.bounced', { bounce: { type: 'Permanent' } }), clock);
  const url = new URL(campaignUnsubscribeUrl(campaignConfig(env), saved.id, address, env.EMAIL_CAMPAIGNS_UNSUBSCRIBE_SECRET));
  const query = Object.fromEntries(url.searchParams);
  assert.equal(verifyUnsubscribe({ ...query, sig: 'a'.repeat(43) }, env.EMAIL_CAMPAIGNS_UNSUBSCRIBE_SECRET), false);
  const unsubscribe = createCampaignUnsubscribeHandler({ db, env, now: () => clock });
  await unsubscribe({ method: 'GET', query }, jsonResponse());
  assert.equal((await db.collection('customer_email_preferences').doc('one').get()).exists, false);
  await unsubscribe({ method: 'POST', query }, jsonResponse());
  await unsubscribe({ method: 'POST', query }, jsonResponse());
  const row = (await campaignRef(db, saved.id).get()).data();
  assert.deepEqual([row.counts.accepted, row.counts.delivered, row.counts.clicked, row.counts.telegram, row.counts.bounced, row.counts.unsubscribed], [1, 1, 1, 1, 1, 1]);
  assert.equal((await db.collection('customer_email_preferences').doc('one').get()).data().enabled, false);
  const suppression = await db.collection('email_suppressions').doc(address).get();
  assert.equal(suppression.data().reason, 'unsubscribe');
  await recordCampaignEvent(db, 'suppression-removed', { type: 'suppression.removed', created_at: recent, data: { email: 'one@example.test' } });
  assert.equal((await suppression.ref.get()).data().active, true);
});

test('test delivery uses only the configured allowlist and passes through the existing Resend sender', async () => {
  const { db, auth } = await fixture([]);
  const testEnv = { ...env, VERCEL_ENV: 'preview', EMAIL_CAMPAIGNS_MODE: 'test', EMAIL_CAMPAIGNS_TEST_RECIPIENTS: 'qa@example.test' };
  const sent = [];
  const handler = createCampaignAdminHandler({ backend: { db, campaignAuth: auth }, env: testEnv, now: () => now,
    authorize: async () => ({ user: { id: owner, email_confirmed_at: old } }), fetchImpl: async (url, init) => {
      sent.push({ url, payload: JSON.parse(init.body), headers: init.headers }); return Response.json({ id: 'test-message' });
    } });
  const body = { ...draft, action: 'test', test_email: 'qa@example.test', operation_id: randomUUID() };
  for (const input of [body, body, { ...body, test_email: 'other@example.test', operation_id: randomUUID() }]) {
    const res = jsonResponse(); await handler({ method: 'POST', body: input }, res);
    assert.equal(res.code, input.test_email === 'qa@example.test' ? 200 : 400);
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.resend.com/emails');
  assert.deepEqual(sent[0].payload.to, ['qa@example.test']);
  assert.match(sent[0].payload.subject, /^\[Test\] /);
  assert.equal(sent[0].headers.Authorization, 'Bearer offline-fixture');
  const cron = createCampaignWorkerHandler({ backend: { db, campaignAuth: auth }, env: testEnv, fetchImpl: () => { throw Error('No sends'); } });
  const unauthorized = jsonResponse(); await cron({ method: 'GET', headers: {} }, unauthorized);
  assert.equal(unauthorized.code, 401);
  const authorized = jsonResponse(); await cron({ method: 'GET', headers: { authorization: 'Bearer fixture-cron' } }, authorized);
  assert.equal(authorized.body.disabled, true);
});

test('email markup sanitizes unsafe HTML, uses safe personalization and renders only one optional CTA', () => {
  const body = validateCampaignCopy({ ...draft, content: '<script>alert(1)</script><img src="javascript:alert(1)" onerror="alert(1)"><p>Hello {{first_name}}</p><a href="{{telegram_link}}" data-cta="true">Join the Morphly Community</a><a href="javascript:alert(1)">Unsafe</a>' }, { ready: true });
  const decorated = renderCampaignEmail(body, { email: 'one@example.test', from: 'mail@example.test', firstName: '<svg/onload=alert(1)>', unsubscribeUrl: 'https://example.test/unsub' });
  assert.doesNotMatch(decorated.html, /<svg|<script|javascript:|onerror=/i);
  assert.match(decorated.html, /&lt;svg/);
  assert.equal((decorated.html.match(/https:\/\/t\.me\/morphly_test/g) || []).length, 1);
  assert.match(decorated.headers['List-Unsubscribe-Post'], /One-Click/);
  assert.doesNotMatch(renderCampaignEmail({ ...body, community_cta: false }, { preview: true, unsubscribeUrl: 'https://example.test/unsub' }).html, /t\.me/);
});
