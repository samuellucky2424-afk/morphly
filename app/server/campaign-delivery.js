import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { sendResendEmail } from './customer-engagement.js';
import { CampaignError, normalizeEmail, renderCampaignEmail } from './campaign-copy.js';
import { hash } from './firebase-store.js';
import { audit, campaignConfig, campaignRef, NEVER, nowIso, preferenceRef, recipientRef, requireDispatch, settingsRef, suppressionRef, zeroCounts } from './campaign-store.js';

const hour = 3600000;
const RETRY_WINDOW = 23 * hour;
const MAX_ATTEMPTS = 6;
const CLAIM_MS = 30000;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function sign(campaignId, address, secret) {
  return createHmac('sha256', secret).update(`campaign-unsubscribe/v1/${campaignId}/${address}`).digest();
}

export function campaignUnsubscribeUrl(config, campaignId, address, secret) {
  const params = new URLSearchParams({ campaign: campaignId, recipient: address, sig: sign(campaignId, address, secret).toString('base64url') });
  return `${config.base}/api/campaign-unsubscribe?${params}`;
}

export function verifyUnsubscribe(query, secret) {
  const { campaign, recipient, sig } = query || {};
  if (typeof secret !== 'string' || secret.length < 32 || typeof campaign !== 'string' || !/^[a-f0-9-]{36}$/.test(campaign)
    || typeof recipient !== 'string' || !/^[a-f0-9]{64}$/.test(recipient) || typeof sig !== 'string' || !/^[\w-]{43}$/.test(sig)) return false;
  const actual = Buffer.from(sig, 'base64url');
  return actual.length === 32 && timingSafeEqual(actual, sign(campaign, recipient, secret));
}

const countsFor = row => ({
  settled: ['accepted', 'failed', 'skipped'].includes(row.dispatch_status), accepted: Boolean(row.accepted_at),
  delivered: Boolean(row.delivered_at), bounced: Boolean(row.bounced_at), failed: Boolean(row.failed_at),
  complained: Boolean(row.complained_at), unsubscribed: Boolean(row.unsubscribed_at), clicked: Boolean(row.clicked_at),
  opened: Boolean(row.opened_at), telegram: Boolean(row.telegram_clicked_at), skipped: row.dispatch_status === 'skipped',
  clicked_delivered: Boolean(row.clicked_at && row.delivered_at), opened_delivered: Boolean(row.opened_at && row.delivered_at),
  unsuccessful: Boolean(row.bounced_at || row.failed_at),
});

function recipientStatus(row) {
  if (row.complained_at) return 'complained';
  if (row.bounced_at) return 'bounced';
  if (row.delivered_at) return 'delivered';
  if (row.failed_at) return 'failed';
  if (row.accepted_at) return 'accepted';
  return row.dispatch_status;
}

function applyRecipient(tx, campaign, campaignDoc, recipient, recipientDoc, changes, now) {
  const row = { ...recipient, ...changes };
  const before = countsFor(recipient);
  const after = countsFor(row);
  const counts = { ...zeroCounts(), ...campaign.counts };
  for (const key of Object.keys(after)) counts[key] += Number(after[key]) - Number(before[key]);
  const updates = { counts, updated_at: nowIso(now) };
  if (campaign.status !== 'cancelled' && counts.settled >= campaign.recipient_count) {
    const issues = counts.unsuccessful + counts.skipped;
    updates.status = issues === 0 ? 'completed' : issues >= campaign.recipient_count ? 'failed' : 'partially_failed';
    updates.completed_at = campaign.completed_at || nowIso(now);
    updates.next_work_at = NEVER;
  }
  tx.update(recipientDoc, { ...changes, status: recipientStatus(row), updated_at: nowIso(now) });
  tx.update(campaignDoc, updates);
}

async function budget(tx, db, config, now) {
  const date = new Date(now);
  const day = nowIso(now).slice(0, 10);
  const monthly = day.slice(0, 7);
  const days = db.collection('email_campaign_limits').doc(`day-${day}`);
  const months = db.collection('email_campaign_limits').doc(`month-${monthly}`);
  const throttle = db.collection('email_campaign_limits').doc('throttle');
  const [daily, monthlyUse, next] = (await Promise.all([tx.get(days), tx.get(months), tx.get(throttle)])).map(s => s.data() || {});
  if ((monthlyUse.count || 0) >= config.monthLimit) return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  if ((daily.count || 0) >= config.dayLimit) return Date.parse(day) + 86400000;
  if ((next.available_at || 0) > now) return next.available_at;
  tx.set(days, { count: (daily.count || 0) + 1 });
  tx.set(months, { count: (monthlyUse.count || 0) + 1 });
  tx.set(throttle, { available_at: now + config.interval });
  return null;
}

async function lockWorker(db, now, budgetMs) {
  const ref = db.collection('email_campaign_limits').doc('worker');
  const lease = randomUUID();
  return db.runTransaction(async tx => {
    if (((await tx.get(ref)).data()?.locked_until || 0) > now) return null;
    tx.set(ref, { lease, locked_until: now + budgetMs + CLAIM_MS });
    return { ref, lease };
  });
}

async function prepareCampaign(db, ref, now) {
  return db.runTransaction(async tx => {
    const campaign = (await tx.get(ref)).data();
    if (!campaign || !['scheduled', 'sending'].includes(campaign.status) || campaign.next_work_at > now) return null;
    if (campaign.next_chunk >= campaign.chunk_count) return campaign;
    const chunkRef = ref.collection('audience_snapshots').doc(String(campaign.next_chunk));
    const chunk = (await tx.get(chunkRef)).data();
    if (!chunk) throw new Error('Expected campaign recipient snapshot');
    for (const row of chunk.recipients) {
      const recipient = ref.collection('email_campaign_recipients').doc(row.address);
      tx.create(recipient, { id: row.address, campaign_id: campaign.id, user_id: row.id, status: 'queued', dispatch_status: 'queued',
        attempt_count: 0, next_attempt_at: now, created_at: nowIso(now), updated_at: nowIso(now) });
    }
    tx.delete(chunkRef);
    const patch = { status: 'sending', started_at: campaign.started_at || nowIso(now), updated_at: nowIso(now), next_chunk: campaign.next_chunk + 1 };
    tx.update(ref, patch);
    return { ...campaign, ...patch };
  });
}

async function claimRecipient(db, campaignDoc, now) {
  const available = campaignDoc.collection('email_campaign_recipients').orderBy('next_attempt_at').limit(1);
  return db.runTransaction(async tx => {
    const [campaignSnap, snapshot] = await Promise.all([tx.get(campaignDoc), tx.get(available)]);
    const campaign = campaignSnap.data();
    if (campaign?.status !== 'sending') return null;
    const doc = snapshot.docs[0];
    const row = doc?.data();
    if (!row || row.next_attempt_at === NEVER) return null;
    if (row.next_attempt_at > now) {
      tx.update(campaignDoc, { next_work_at: row.next_attempt_at });
      return null;
    }
    const lease = randomUUID();
    tx.update(doc.ref, { lease, next_attempt_at: now + CLAIM_MS, last_claimed_at: nowIso(now) });
    return { ref: doc.ref, row, lease };
  });
}

async function loadRecipient(db, auth, row) {
  const userId = row.user_id;
  const [user, profile, preferences, suppression, wallets] = await Promise.all([
    auth.getUser(userId).catch(error => { if (error.code === 'auth/user-not-found') return null; throw error; }),
    db.collection('users').doc(userId).get(),
    db.collection('customer_email_preferences').where('user_id', '==', userId).get(),
    suppressionRef(db, row.id).get(),
    db.collection('wallets').where('user_id', '==', userId).limit(1).get(),
  ]);
  const email = normalizeEmail(user?.email);
  if (!email || !user.emailVerified || user.disabled || hash(email) !== row.id || profile.data()?.account_status !== 'active'
    || preferences.docs.some(doc => doc.data().enabled === false) || suppression.exists && suppression.data().active !== false) return null;
  const info = profile.data();
  const name = String(info.first_name || info.name || user.displayName || '').trim();
  return { email, firstName: name.split(/\s+/)[0], username: info.username || user.displayName || '', credits: wallets.docs[0]?.data()?.credits ?? null };
}

function maskEmail(email) {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
}

function safeFailure(error) {
  const status = Number(error?.status);
  return status >= 400 && status <= 599 ? `Resend HTTP ${status}` : 'Delivery temporarily unavailable';
}

async function finishClaim(db, campaignDoc, claim, changes, now, providerId = null) {
  return db.runTransaction(async tx => {
    const [campaign, fresh] = (await Promise.all([tx.get(campaignDoc), tx.get(claim.ref)])).map(s => s.data());
    if (fresh?.lease !== claim.lease) return false;
    const mapping = providerId ? db.collection('email_campaign_provider_messages').doc(hash(providerId)) : null;
    if (mapping) {
      const existing = (await tx.get(mapping)).data();
      if (existing && (existing.campaign !== campaign.id || existing.recipient !== fresh.id)) throw new Error('Provider message already belongs to another recipient');
    }
    applyRecipient(tx, campaign, campaignDoc, fresh, claim.ref, { lease: null, ...changes }, now);
    if (mapping) tx.set(mapping, { campaign: campaign.id, recipient: fresh.id, needs_reconcile: true });
    return true;
  });
}

async function beginAttempt(db, campaignDoc, claim, payload, config, now) {
  return db.runTransaction(async tx => {
    const [campaign, fresh] = (await Promise.all([tx.get(campaignDoc), tx.get(claim.ref)])).map(s => s.data());
    if (fresh?.lease !== claim.lease) return null;
    const canonicalPref = await tx.get(preferenceRef(db, fresh.user_id));
    const suppression = await tx.get(suppressionRef(db, fresh.id));
    if (canonicalPref.data()?.enabled === false || suppression.exists && suppression.data().active !== false) {
      applyRecipient(tx, campaign, campaignDoc, fresh, claim.ref, { lease: null, dispatch_status: 'skipped', next_attempt_at: NEVER, payload: null, failure: 'Email preference or suppression changed' }, now);
      return null;
    }
    const next = await budget(tx, db, config, now);
    if (next !== null) {
      tx.update(claim.ref, { lease: null, next_attempt_at: next });
      return { wait: next - now };
    }
    const attempt = { attempt_count: fresh.attempt_count + 1, first_attempt_at: fresh.first_attempt_at || now, last_attempt_at: nowIso(now), payload: fresh.payload || payload };
    tx.update(claim.ref, attempt);
    return attempt;
  });
}

export async function runCampaignWorker(db, auth, { env = process.env, now = Date.now, fetchImpl = fetch, budgetMs = 44000, delay = pause } = {}) {
  const config = campaignConfig(env);
  if (!db || !auth || config.mode !== 'live' || !config.ready) return { processed: 0, disabled: true };
  const started = now();
  const lock = await lockWorker(db, started, budgetMs);
  if (!lock) return { processed: 0, busy: true };
  let processed = 0;
  const deadline = started + budgetMs;
  try {
    const pending = await db.collection('email_campaign_provider_messages').where('needs_reconcile', '==', true).limit(10).get();
    for (const item of pending.docs) {
      if (now() + 9500 >= deadline) break;
      await reconcileCampaignEvents(db, item.id, now());
    }
    for (let i = 0; i < 200 && now() + 9500 < deadline; i++) {
      const campaigns = await db.collection('email_campaigns').where('next_work_at', '<=', now()).orderBy('next_work_at').limit(1).get();
      const campaignDoc = campaigns.docs[0]?.ref;
      if (!campaignDoc) break;
      const campaign = await prepareCampaign(db, campaignDoc, now());
      if (!campaign || campaign.next_chunk < campaign.chunk_count) continue;
      const claim = await claimRecipient(db, campaignDoc, now());
      if (!claim) continue;
      const expired = claim.row.first_attempt_at && claim.row.first_attempt_at + RETRY_WINDOW <= now();
      if (expired || claim.row.attempt_count >= MAX_ATTEMPTS) {
        await finishClaim(db, campaignDoc, claim, { dispatch_status: 'failed', failed_at: nowIso(now()), next_attempt_at: NEVER, payload: null,
          failure: expired ? 'Provider deduplication window elapsed. Review delivery before notifying this recipient.' : 'Retry limit reached. Review delivery.' }, now());
        processed++;
        continue;
      }
      let info;
      try { info = await loadRecipient(db, auth, claim.row); }
      catch {
        await finishClaim(db, campaignDoc, claim, { next_attempt_at: now() + 60000, failure: 'Account verification temporarily unavailable' }, now());
        continue;
      }
      if (!info) {
        await finishClaim(db, campaignDoc, claim, { dispatch_status: 'skipped', next_attempt_at: NEVER, payload: null, failure: 'Account or email is no longer eligible' }, now());
        processed++;
        continue;
      }
      const unsubscribeUrl = campaignUnsubscribeUrl(config, campaign.id, claim.row.id, env.EMAIL_CAMPAIGNS_UNSUBSCRIBE_SECRET);
      const payload = claim.row.payload || {
        ...renderCampaignEmail(campaign, { ...info, from: campaign.sender_address, unsubscribeUrl }),
        tags: [{ name: 'morphly_campaign', value: campaign.id }, { name: 'morphly_recipient', value: claim.row.id }],
      };
      const attempt = await beginAttempt(db, campaignDoc, claim, payload, config, now());
      if (!attempt) continue;
      if (attempt.wait) {
        if (attempt.wait < 2000 && now() + attempt.wait + 9500 < deadline) await delay(attempt.wait);
        continue;
      }
      let providerId;
      try {
        providerId = await sendResendEmail(attempt.payload, `campaign/${campaign.id}/${claim.row.id}`, { apiKey: env.RESEND_API_KEY, fetchImpl });
      } catch (error) {
        const status = Number(error?.status);
        const retry = (!status || status === 408 || status === 409 || status === 429 || status >= 500) && attempt.attempt_count < MAX_ATTEMPTS;
        const date = new Date(now());
        const quotaReset = error?.quota === 'monthly_quota_exceeded' ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
          : error?.quota === 'daily_quota_exceeded' ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1) : 0;
        const next = Math.max(quotaReset, now() + Math.max(Number(error?.retryAfterMs) || 0, 30000 * 2 ** (attempt.attempt_count - 1)));
        const canRetry = retry && next < attempt.first_attempt_at + RETRY_WINDOW;
        await finishClaim(db, campaignDoc, claim, { failure: safeFailure(error), next_attempt_at: canRetry ? next : NEVER,
          ...(canRetry ? {} : { dispatch_status: 'failed', failed_at: nowIso(now()), payload: null }) }, now());
        if (status === 429) {
          await db.runTransaction(async tx => {
            const throttle = db.collection('email_campaign_limits').doc('throttle');
            const current = (await tx.get(throttle)).data()?.available_at || 0;
            tx.set(throttle, { available_at: Math.max(current, next) });
          });
          break;
        }
        continue;
      }
      await finishClaim(db, campaignDoc, claim, { dispatch_status: 'accepted', accepted_at: nowIso(now()), provider_message_id: providerId,
        masked_email: maskEmail(info.email), next_attempt_at: NEVER, payload: null, failure: null }, now(), providerId);
      await reconcileCampaignEvents(db, hash(providerId), now());
      processed++;
      if (now() + config.interval + 9500 < deadline) await delay(config.interval);
    }
    return { processed };
  } finally {
    await db.runTransaction(async tx => {
      if ((await tx.get(lock.ref)).data()?.lease === lock.lease) tx.delete(lock.ref);
    });
  }
}

const EVENT_MARKERS = {
  'email.sent': 'accepted_at', 'email.delivered': 'delivered_at', 'email.delivery_delayed': 'delayed_at',
  'email.bounced': 'bounced_at', 'email.failed': 'failed_at', 'email.suppressed': 'failed_at',
  'email.complained': 'complained_at', 'email.opened': 'opened_at', 'email.clicked': 'clicked_at',
};

function clickKey(value) {
  try {
    const url = new URL(value);
    if (url.pathname === '/api/campaign-unsubscribe') return null;
    if (url.hostname === 't.me') url.search = '';
    url.hash = '';
    return hash(url.href.replace(/\/$/, ''));
  } catch { return null; }
}

async function applyEvent(db, eventRef, now) {
  await db.runTransaction(async tx => {
    const event = (await tx.get(eventRef)).data();
    if (!event || event.applied) return;
    const indexRef = db.collection('email_campaign_provider_messages').doc(event.provider_key);
    const index = (await tx.get(indexRef)).data();
    const map = index || event.target;
    if (!map) return;
    const campaignDoc = campaignRef(db, map.campaign);
    const recipientDoc = recipientRef(db, map.campaign, map.recipient);
    const [campaign, recipient] = (await Promise.all([tx.get(campaignDoc), tx.get(recipientDoc)])).map(s => s.data());
    if (!campaign || !recipient || !recipient.first_attempt_at || recipient.provider_message_id && recipient.provider_message_id !== event.provider_message_id) return;
    const marker = EVENT_MARKERS[event.type];
    const earlier = (key) => !recipient[key] || event.occurred_at < recipient[key] ? event.occurred_at : recipient[key];
    const changes = { [marker]: earlier(marker), ...(index ? {} : { dispatch_status: 'accepted', accepted_at: earlier('accepted_at'),
      provider_message_id: event.provider_message_id, next_attempt_at: NEVER, lease: null, payload: null, failure: null }) };
    if (event.type === 'email.clicked' && event.link_key && event.link_key === clickKey(campaign.community_url)) changes.telegram_clicked_at = earlier('telegram_clicked_at');
    if (event.type === 'email.bounced' || event.type === 'email.failed' || event.type === 'email.suppressed') {
      changes.failure = event.type === 'email.bounced' ? 'Provider reported a bounce' : event.type === 'email.suppressed' ? 'Provider suppressed this address' : 'Provider reported a failed delivery';
    }
    if (event.suppressed) {
      const suppression = suppressionRef(db, recipient.id);
      const old = (await tx.get(suppression)).data();
      setProviderSuppression(tx, suppression, old, event.type, event.occurred_at);
    }
    if (!index) tx.set(indexRef, { ...map, needs_reconcile: true });
    applyRecipient(tx, campaign, campaignDoc, recipient, recipientDoc, changes, now);
    tx.update(eventRef, { applied: true, campaign_id: map.campaign, recipient_id: map.recipient, applied_at: nowIso(now) });
  });
}

async function reconcileCampaignEvents(db, providerKey, now) {
  const ref = db.collection('email_events').where('provider_key', '==', providerKey);
  const { docs } = await ref.get();
  for (const doc of docs.filter(item => !item.data().applied)) await applyEvent(db, doc.ref, now);
  const mapping = db.collection('email_campaign_provider_messages').doc(providerKey);
  await db.runTransaction(async tx => {
    if ((await tx.get(mapping)).exists) tx.update(mapping, { needs_reconcile: false });
  });
}

export async function recordCampaignEvent(db, eventId, event, now = Date.now()) {
  const date = Date.parse(event?.data?.click?.timestamp || event?.created_at);
  if (!Number.isFinite(date)) return;
  const ref = db.collection('email_events').doc(hash(eventId));
  const suppressionEvent = ['suppression.added', 'suppression.removed'].includes(event?.type);
  if (suppressionEvent) {
    const email = normalizeEmail(event.data?.email);
    if (!email) return;
    const suppression = suppressionRef(db, hash(email));
    await db.runTransaction(async tx => {
      const [existing, old] = (await Promise.all([tx.get(ref), tx.get(suppression)])).map(doc => doc.data());
      if (existing) return;
      setProviderSuppression(tx, suppression, old, event.type, nowIso(date));
      tx.create(ref, { type: event.type, occurred_at: nowIso(date), received_at: nowIso(now), applied: true, expires_at: new Date(now + 90 * 86400000) });
    });
    return;
  }
  if (!Object.hasOwn(EVENT_MARKERS, event?.type) || !/^[a-zA-Z0-9_-]{1,200}$/.test(event?.data?.email_id || '')) return;
  const link_key = event.type === 'email.clicked' ? clickKey(event.data.click?.link) : null;
  if (event.type === 'email.clicked' && !link_key) return;
  const { morphly_campaign: campaign, morphly_recipient: recipient } = event.data.tags || {};
  const target = typeof campaign === 'string' && /^[a-f0-9-]{36}$/.test(campaign) && typeof recipient === 'string' && /^[a-f0-9]{64}$/.test(recipient) ? { campaign, recipient } : null;
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).exists) return;
    const provider_key = hash(event.data.email_id);
    const bounce = String(event.data.bounce?.type || '').toLowerCase();
    tx.create(ref, { type: event.type, provider_key, provider_message_id: event.data.email_id, target, occurred_at: nowIso(date), received_at: nowIso(now),
      link_key,
      suppressed: event.type === 'email.complained' || event.type === 'email.suppressed' || event.type === 'email.bounced' && /permanent|hard/.test(bounce),
      applied: false, expires_at: new Date(now + 90 * 86400000) });
  });
  await applyEvent(db, ref, now);
}

function setProviderSuppression(tx, ref, old, type, at) {
  if (old?.reason === 'unsubscribe' || old?.provider_event_at > at || old?.provider_event_at === at && type !== 'suppression.removed') return;
  tx.set(ref, { reason: type, active: type !== 'suppression.removed', provider_event_at: at, updated_at: at }, { merge: true });
}

export async function syncCampaignSuppressions(db, { env, now, admin, fetchImpl = fetch }) {
  if (!env.RESEND_API_KEY?.trim()) throw new CampaignError('Configure the Resend key to sync suppressions.', 409);
  const signal = AbortSignal.timeout(16000);
  const rows = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const url = new URL('https://api.resend.com/suppressions');
    url.searchParams.set('limit', '100');
    if (cursor) url.searchParams.set('after', cursor);
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` }, signal });
    if (!response.ok) throw new CampaignError('Resend could not list suppressions with the configured key.', 502);
    const result = await response.json();
    if (!Array.isArray(result.data)) throw new CampaignError('Resend returned invalid suppression data.', 502);
    rows.push(...result.data);
    if (!result.has_more) { cursor = null; break; }
    const next = result.data.at(-1)?.id;
    if (!next || next === cursor) throw new CampaignError('Resend did not return a suppression cursor.', 502);
    cursor = next;
  }
  if (cursor) throw new CampaignError('Provider suppression list exceeds the import limit.', 422);
  const latest = new Map();
  for (const row of rows) {
    const email = normalizeEmail(row.email);
    const date = Date.parse(row.created_at);
    if (email && Number.isFinite(date)) {
      const key = hash(email);
      latest.set(key, Math.max(date, latest.get(key) || 0));
    }
  }
  const entries = [...latest];
  for (let offset = 0; offset < entries.length; offset += 150) {
    const page = entries.slice(offset, offset + 150);
    await db.runTransaction(async tx => {
      const refs = page.map(([key]) => suppressionRef(db, key));
      const previous = await Promise.all(refs.map(ref => tx.get(ref)));
      for (let i = 0; i < refs.length; i++) setProviderSuppression(tx, refs[i], previous[i].data(), 'suppression.added', nowIso(page[i][1]));
    });
  }
  await db.runTransaction(async tx => audit(tx, db, admin, 'suppressions_synced', 'settings', { count: entries.length }, now, 'email_campaign_settings'));
  return { imported: entries.length };
}

export async function unsubscribeCampaignRecipient(db, id, address, now = Date.now()) {
  const c = campaignRef(db, id);
  const r = recipientRef(db, id, address);
  return db.runTransaction(async tx => {
    const [campaign, recipient] = (await Promise.all([tx.get(c), tx.get(r)])).map(s => s.data());
    if (!recipient || !campaign) return false;
    if (recipient.unsubscribed_at) return true;
    const preference = preferenceRef(db, recipient.user_id);
    const old = (await tx.get(preference)).data();
    tx.set(preference, { user_id: recipient.user_id, enabled: false, unsubscribe_token: old?.unsubscribe_token || randomUUID(), updated_at: nowIso(now) }, { merge: true });
    tx.set(suppressionRef(db, address), { reason: 'unsubscribe', active: true, updated_at: nowIso(now) }, { merge: true });
    applyRecipient(tx, campaign, c, recipient, r, { unsubscribed_at: nowIso(now) }, now);
    return true;
  });
}

export async function sendCampaignTest(db, campaign, email, { env, admin, requestId, now, fetchImpl }) {
  const config = campaignConfig(env);
  requireDispatch(config, true);
  if (!email || (config.mode === 'test' || config.allowlist.length) && !config.allowlist.includes(email)) throw new CampaignError('Use an allowed test address.');
  const telegram = campaign.community_url || (await settingsRef(db).get()).data()?.telegram_url;
  if (campaign.community_cta && !telegram) throw new CampaignError('Set a Telegram invitation URL first.');
  const ref = db.collection('email_campaign_test_requests').doc(hash(`${admin}/${requestId}`));
  const payload = renderCampaignEmail({ ...campaign, subject: `[Test] ${campaign.subject}` }, { email, from: config.from, telegram,
    unsubscribeUrl: `${config.base}/api/campaign-unsubscribe?test=1` });
  delete payload.headers;
  const claim = await db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (row?.provider_message_id) return { sent: true };
    if (row?.started_at && row.started_at + RETRY_WINDOW <= now) throw new CampaignError('This test send expired. Start a new test.', 409);
    const next = await budget(tx, db, config, now);
    if (next !== null) throw new CampaignError('Campaign email allowance is busy or exhausted. Try again later.', 429);
    if (!row) {
      tx.create(ref, { started_at: now, payload });
      audit(tx, db, admin, 'test_requested', requestId, {}, now);
    }
    return { payload: row?.payload || payload };
  });
  if (!claim.sent) {
    let id;
    try { id = await sendResendEmail(claim.payload, `campaign-test/${hash(`${admin}/${requestId}`)}`, { apiKey: env.RESEND_API_KEY, fetchImpl }); }
    catch { throw new CampaignError('Resend did not confirm the test. Retry this test to check delivery safely.', 502); }
    await ref.update({ provider_message_id: id, payload: null, accepted_at: nowIso(now) });
  }
  return { accepted: true };
}
