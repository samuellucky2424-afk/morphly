import { waitUntil } from '@vercel/functions';
import { Webhook } from 'svix';
import { firebaseAdmin } from '../firebase-admin.js';
import { requireAdminContext } from '../../../shared/admin-auth.js';
import { cronAuthorized, escapeHtml, SOFTWARE_URL } from '../customer-engagement.js';
import { CampaignError, normalizeEmail, renderCampaignEmail, validateCampaignCopy } from '../campaign-copy.js';
import { AUDIENCE_LIMIT, collectAudience, SEGMENTS, validateAudience } from '../campaign-audience.js';
import { campaignConfig, campaignId, campaignPublic, campaignRef, changeCampaign, changeTemplate, duplicateCampaign, enforceRate,
  launchCampaign, previewFingerprint, readTemplates, saveCampaign, saveCampaignSettings, settingsRef, zeroCounts } from '../campaign-store.js';
import { recordCampaignEvent, runCampaignWorker, sendCampaignTest, syncCampaignSuppressions, unsubscribeCampaignRecipient, verifyUnsubscribe } from '../campaign-delivery.js';

const statuses = new Set(['draft', 'scheduled', 'sending', 'completed', 'partially_failed', 'failed', 'cancelled']);
const noStore = res => res.setHeader('Cache-Control', 'no-store');
const emailPermissionVerified = user => Boolean(user?.email_confirmed_at);

function failure(res, error, route) {
  if (error instanceof CampaignError) return res.status(error.status).json({ error: error.message });
  console.error('[email-campaigns]', route, typeof error?.code === 'number' ? error.code : 'request_failed');
  return res.status(503).json({ error: 'Email campaigns are temporarily unavailable. Try again.' });
}

function clickRate(row) {
  return row.click_tracking && row.counts?.delivered ? 100 * (row.counts.clicked_delivered || 0) / row.counts.delivered : null;
}

async function campaignPage(db, query) {
  const list = db.collection('email_campaigns');
  const limit = 30;
  const status = query.status;
  if (status && !statuses.has(status)) throw new CampaignError('Unknown campaign status.');
  let ordered = status ? list.where('status', '==', status).orderBy('created_at', 'desc') : list.orderBy('created_at', 'desc');
  let after;
  if (query.cursor) {
    after = await list.doc(campaignId(query.cursor)).get();
    if (after.exists) ordered = ordered.startAfter(after);
  }
  try {
    const snapshot = await ordered.limit(limit + 1).get();
    return { campaigns: snapshot.docs.slice(0, limit).map(doc => campaignPublic(doc.data())), next: snapshot.size > limit ? snapshot.docs[limit - 1].id : null };
  } catch (error) {
    if (!status || ![9, 'failed-precondition', 'FAILED_PRECONDITION'].includes(error?.code) || !/index/i.test(error.message)) throw error;
  }

  // Use the single-field index while the composite status index is being provisioned.
  const history = list.orderBy('created_at', 'desc');
  const campaigns = [];
  for (let batch = 0; batch < 12; batch++) {
    const page = await (after?.exists ? history.startAfter(after) : history).limit(150).get();
    for (const doc of page.docs) {
      const row = doc.data();
      if (row.status === status) {
        if (campaigns.length === limit) return { campaigns, next: after.id };
        campaigns.push(campaignPublic(row));
      }
      after = doc;
    }
    if (page.size < 150) return { campaigns, next: null };
  }
  return { campaigns, next: after.id };
}

async function overview(db) {
  const collection = db.collection('email_campaigns').select('counts', 'click_tracking', 'open_tracking');
  const totals = { campaigns_sent: 0, delivered: 0, unsuccessful: 0, accepted: 0, bounced: 0, failed: 0,
    complained: 0, unsubscribed: 0, clicked: 0, opened: 0, opened_delivered: 0, telegram: 0 };
  let rated = 0, sumRate = 0, openDelivered = 0, trackedDeliveries = 0, cursor;
  for (let i = 0; i < 100; i++) {
    const page = await (cursor ? collection.startAfter(cursor) : collection).limit(300).get();
    for (const doc of page.docs) {
      const row = doc.data();
      const counts = { ...zeroCounts(), ...row.counts };
      if (counts.accepted) totals.campaigns_sent++;
      for (const key of Object.keys(totals).filter(key => key !== 'campaigns_sent')) totals[key] += counts[key];
      if (row.open_tracking) { openDelivered += counts.opened_delivered; trackedDeliveries += counts.delivered; }
      const rate = clickRate(row);
      if (rate !== null) { rated++; sumRate += rate; }
    }
    if (page.size < 300) return { ...totals, average_click_rate: rated ? sumRate / rated : null, open_rate: trackedDeliveries ? 100 * openDelivered / trackedDeliveries : null };
    cursor = page.docs.at(-1);
  }
  throw new CampaignError('Campaign history exceeds the reporting limit.', 422);
}

async function details(db, query) {
  const ref = campaignRef(db, campaignId(query.id));
  const campaign = campaignPublic((await ref.get()).data(), true);
  const limit = 50;
  let ordered = ref.collection('email_campaign_recipients').orderBy('id');
  if (query.cursor) {
    if (typeof query.cursor !== 'string' || !/^[a-f0-9]{64}$/.test(query.cursor)) throw new CampaignError('Invalid recipient page.');
    ordered = ordered.startAfter(query.cursor);
  }
  const snapshot = await ordered.limit(limit + 1).get();
  const recipients = snapshot.docs.slice(0, limit).map(doc => {
    const { payload, lease, next_attempt_at, first_attempt_at, ...row } = doc.data();
    return row;
  });
  return { campaign, recipients, audience_label: SEGMENTS[campaign.audience?.segment]?.[0], next: snapshot.size > limit ? snapshot.docs[limit - 1].id : null };
}

export function createCampaignAdminHandler({ backend = firebaseAdmin, authorize = requireAdminContext, env = process.env,
  now = Date.now, fetchImpl = fetch, defer = waitUntil } = {}) {
  return async (req, res) => {
    noStore(res);
    if (!['GET', 'POST'].includes(req.method)) return res.status(405).json({ error: 'Method not allowed.' });
    if (!backend?.db || !backend.campaignAuth) return res.status(503).json({ error: 'Campaign storage is unavailable.' });
    const { db, campaignAuth: auth } = backend;
    try {
      const context = await authorize(req, res, backend);
      if (!context) return;
      if (!emailPermissionVerified(context.user)) return res.status(403).json({ error: 'Verify your administrator email before managing campaigns.' });
      const admin = context.user.id;
      const time = now();
      const config = campaignConfig(env);
      const opts = { now: time, mode: config.mode, allowlist: config.allowlist };
      if (req.method === 'GET') {
        const query = req.query || {};
        await enforceRate(db, `read/${admin}`, { limit: 120, ms: 60000, now: time });
        if (query.view === 'templates') return res.json({ templates: await readTemplates(db, time) });
        if (query.view === 'detail') return res.json(await details(db, query));
        if (query.view === 'analytics') return res.json({ overview: await overview(db), tracking: { click: config.clickTracking, open: config.openTracking } });
        if (query.view === 'search') {
          const search = typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 100) : '';
          if (search.length < 3) throw new CampaignError('Enter at least three characters to find an account.');
          await enforceRate(db, `audience/${admin}`, { limit: 20, ms: 60000, now: time });
          const audience = await collectAudience(db, auth, validateAudience(), { ...opts, search });
          return res.json({ users: audience.recipients.slice(0, 20).map(({ id, name, email }) => ({ id, name, email })) });
        }
        if (query.view === 'settings') {
          const settings = (await settingsRef(db).get()).data();
          return res.json({ telegram_url: settings?.telegram_url || '', sender_address: config.from, configured: config.ready, mode: config.mode,
            test_restricted: config.mode === 'test' || config.allowlist.length > 0, click_tracking: config.clickTracking, open_tracking: config.openTracking,
            daily_limit: config.dayLimit, monthly_limit: config.monthLimit });
        }
        const [page, summary] = await Promise.all([campaignPage(db, query), query.cursor ? null : overview(db)]);
        return res.json({ ...page, overview: summary, segments: SEGMENTS, tracking: { click: config.clickTracking, open: config.openTracking } });
      }
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || JSON.stringify(body).length > 65000) throw new CampaignError('Invalid or oversized campaign request.');
      await enforceRate(db, `action/${admin}`, { limit: 60, ms: 60000, now: time });
      if (body.action === 'audience') {
        await enforceRate(db, `audience/${admin}`, { limit: 20, ms: 60000, now: time });
        const { eligible, excluded, fingerprint } = await collectAudience(db, auth, validateAudience(body.audience), opts);
        return res.json({ eligible, excluded, fingerprint, limit: AUDIENCE_LIMIT });
      }
      if (body.action === 'preview') {
        const copy = validateCampaignCopy(body);
        const settings = (await settingsRef(db).get()).data();
        const preview = renderCampaignEmail(copy, { firstName: 'Alex', username: 'Alex', credits: 120, preview: true,
          telegram: settings?.telegram_url, unsubscribeUrl: `${config.base}/api/campaign-unsubscribe?test=1` });
        return res.json({ ...preview, sender: config.from ? `${copy.sender_name} <${config.from}>` : 'Verified sender not configured', missing_telegram: copy.community_cta && !copy.community_url && !settings?.telegram_url,
          fingerprint: previewFingerprint(copy, settings?.telegram_url, config.from), can_send: config.ready && config.mode === 'live', can_test: config.ready && config.mode !== 'disabled' });
      }
      if (body.action === 'save') return res.json({ campaign: await saveCampaign(db, body, admin, time) });
      if (body.action === 'duplicate') return res.json({ campaign: await duplicateCampaign(db, body, admin, time) });
      if (['cancel', 'delete'].includes(body.action)) return res.json(await changeCampaign(db, body, admin, time));
      if (['save-template', 'duplicate-template', 'delete-template'].includes(body.action)) return res.json(await changeTemplate(db, body, admin, time));
      if (body.action === 'save-settings') return res.json(await saveCampaignSettings(db, body, admin, time));
      if (body.action === 'sync-suppressions') {
        await enforceRate(db, `suppression-sync/${admin}`, { limit: 4, ms: 3600000, now: time });
        return res.json(await syncCampaignSuppressions(db, { env, now: time, admin, fetchImpl }));
      }
      if (body.action === 'test') {
        await enforceRate(db, `test/${admin}`, { limit: 5, ms: 3600000, now: time });
        return res.json(await sendCampaignTest(db, validateCampaignCopy(body, { ready: true }), normalizeEmail(body.test_email),
          { env, admin, requestId: campaignId(body.operation_id), now: time, fetchImpl }));
      }
      if (['send', 'schedule'].includes(body.action)) {
        await enforceRate(db, `launch/${admin}`, { limit: 10, ms: 3600000, now: time });
        const campaign = await launchCampaign(db, auth, body, admin, { now: time, config });
        // The durable Firestore state is committed before this opportunistic kick.
        if (body.action === 'send' && campaign.status === 'scheduled') defer(runCampaignWorker(db, auth, { env, now, fetchImpl, budgetMs: 22500 }).catch(() => console.error('[email-campaigns] background worker interrupted')));
        return res.status(202).json({ campaign });
      }
      throw new CampaignError('Unknown campaign action.');
    } catch (error) { return failure(res, error, 'admin'); }
  };
}

async function rawWebhookBody(req) {
  const raw = req.rawBody ?? (Buffer.isBuffer(req.body) || typeof req.body === 'string' ? req.body : null);
  if (raw) {
    if (Buffer.byteLength(raw) > 262144) throw new CampaignError('Webhook payload is too large.', 413);
    return Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  }
  if (!req.readable && typeof req[Symbol.asyncIterator] !== 'function') throw new CampaignError('Raw webhook body required.');
  const chunks = [];
  let bytes = 0;
  for await (const data of req) {
    const chunk = Buffer.from(data);
    bytes += chunk.length;
    if (bytes > 262144) throw new CampaignError('Webhook payload is too large.', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createCampaignWebhookHandler({ db = firebaseAdmin?.db, env = process.env, now = Date.now } = {}) {
  return async (req, res) => {
    noStore(res);
    if (req.method !== 'POST') return res.status(405).end();
    if (!env.RESEND_CAMPAIGN_WEBHOOK_SECRET || !db) return res.status(503).end();
    try {
      const body = await rawWebhookBody(req);
      const headers = Object.fromEntries(['svix-id', 'svix-timestamp', 'svix-signature'].map(name => [name, req.headers?.[name]]));
      if (Object.values(headers).some(value => typeof value !== 'string' || value.length > 8192)) return res.status(400).json({ error: 'Invalid webhook signature.' });
      let event;
      try {
        new Webhook(env.RESEND_CAMPAIGN_WEBHOOK_SECRET).verify(body, headers);
        event = JSON.parse(body.toString('utf8'));
      }
      catch { return res.status(400).json({ error: 'Invalid webhook signature.' }); }
      await recordCampaignEvent(db, headers['svix-id'], event, now());
      return res.status(200).json({ received: true });
    } catch (error) { return failure(res, error, 'webhook'); }
  };
}

export function createCampaignUnsubscribeHandler({ db = firebaseAdmin?.db, env = process.env, now = Date.now } = {}) {
  return async (req, res) => {
    noStore(res);
    if (!['GET', 'POST'].includes(req.method)) return res.status(405).end();
    const query = req.query || {};
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    const page = (title, content, status = 200) => res.status(status).send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><main style="font:17px/1.6 system-ui;max-width:540px;margin:50px auto;padding:24px;color:#242122"><h1>${title}</h1>${content}<p><a href="${SOFTWARE_URL}">Return to Morphly</a></p></main></html>`);
    if (query.test === '1' && req.method === 'GET') return page('Email preview', '<p>Test emails do not change any customer preferences.</p>');
    if (!verifyUnsubscribe(query, env.EMAIL_CAMPAIGNS_UNSUBSCRIBE_SECRET)) return page('Invalid link', '<p>This unsubscribe link could not be verified.</p>', 400);
    if (!db) return page('Preferences unavailable', '<p>Please try again shortly.</p>', 503);
    try {
      if (req.method === 'POST') {
        if (!await unsubscribeCampaignRecipient(db, query.campaign, query.recipient, now())) return page('Link unavailable', '<p>This unsubscribe link could not be found.</p>', 404);
        return page('You’re unsubscribed', '<p>You will no longer receive Morphly marketing emails. Essential account and payment messages will still arrive.</p>');
      }
      const action = `?${new URLSearchParams({ campaign: query.campaign, recipient: query.recipient, sig: query.sig })}`;
      return page('Email preferences', `<p>Stop receiving Morphly marketing emails.</p><form method="post" action="${escapeHtml(action)}"><button type="submit">Unsubscribe</button></form>`);
    } catch { return page('Preferences unavailable', '<p>Please try again shortly.</p>', 503); }
  };
}

export function createCampaignWorkerHandler({ backend = firebaseAdmin, env = process.env, now = Date.now, fetchImpl = fetch } = {}) {
  return async (req, res) => {
    noStore(res);
    if (req.method !== 'GET') return res.status(405).end();
    if (!cronAuthorized(req.headers?.authorization, env.CRON_SECRET)) return res.status(401).json({ error: 'Unauthorized' });
    try { return res.json(await runCampaignWorker(backend?.db, backend?.campaignAuth, { env, now, fetchImpl, budgetMs: 45000 })); }
    catch (error) { return failure(res, error, 'worker'); }
  };
}
