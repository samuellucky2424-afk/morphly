import { randomUUID } from 'node:crypto';
import { hash } from './firebase-store.js';
import { CAMPAIGN_TEMPLATES } from './campaign-templates.js';
import { campaignSender, CampaignError, normalizeEmail, telegramUrl, validateCampaignCopy } from './campaign-copy.js';
import { AUDIENCE_LIMIT, collectAudience, validateAudience } from './campaign-audience.js';
import { SOFTWARE_URL } from './customer-engagement.js';

export const NEVER = Number.MAX_SAFE_INTEGER;
export const AUDIENCE_CHUNK = 100;
export const zeroCounts = () => ({ settled: 0, accepted: 0, delivered: 0, bounced: 0, failed: 0, complained: 0, unsubscribed: 0,
  clicked: 0, opened: 0, clicked_delivered: 0, opened_delivered: 0, telegram: 0, skipped: 0, unsuccessful: 0 });
export const campaignRef = (db, id) => db.collection('email_campaigns').doc(id);
export const recipientRef = (db, id, address) => campaignRef(db, id).collection('email_campaign_recipients').doc(address);
export const preferenceRef = (db, id) => db.collection('customer_email_preferences').doc(id);
export const suppressionRef = (db, address) => db.collection('email_suppressions').doc(address);
export const settingsRef = db => db.collection('email_campaign_settings').doc('settings');
export const nowIso = now => new Date(now).toISOString();

export function campaignConfig(env = process.env) {
  const from = campaignSender(env);
  const allowlist = String(env.EMAIL_CAMPAIGNS_TEST_RECIPIENTS || '').split(',').map(normalizeEmail).filter(Boolean);
  const mode = env.EMAIL_CAMPAIGNS_MODE === 'live' && env.VERCEL_ENV === 'production' ? 'live'
    : env.EMAIL_CAMPAIGNS_MODE === 'test' ? 'test' : 'disabled';
  const limit = (name, fallback, max) => {
    const value = Number(env[name]);
    return Number.isSafeInteger(value) && value > 0 ? Math.min(max, value) : fallback;
  };
  let base = SOFTWARE_URL;
  try { const url = new URL(env.EMAIL_PUBLIC_BASE_URL); if (url.protocol === 'https:' && !url.username && !url.password) base = url.origin; } catch { /* use the established public URL */ }
  const ready = Boolean(from && env.RESEND_API_KEY?.trim() && env.RESEND_CAMPAIGN_WEBHOOK_SECRET?.startsWith('whsec_') && env.EMAIL_CAMPAIGNS_UNSUBSCRIBE_SECRET?.length >= 32);
  return { mode, allowlist: [...new Set(allowlist)], from, ready, base, openTracking: env.EMAIL_CAMPAIGNS_OPEN_TRACKING === 'true',
    clickTracking: env.EMAIL_CAMPAIGNS_CLICK_TRACKING === 'true', dayLimit: limit('EMAIL_CAMPAIGNS_DAILY_LIMIT', 60, 100000),
    monthLimit: limit('EMAIL_CAMPAIGNS_MONTHLY_LIMIT', 1500, 1000000), interval: Math.ceil(1000 / limit('EMAIL_CAMPAIGNS_REQUESTS_PER_SECOND', 1, 10)) };
}

export function requireDispatch(config, test = false) {
  if (!config.ready || (test ? !['test', 'live'].includes(config.mode) : config.mode !== 'live')) {
    throw new CampaignError(test ? 'Test delivery is disabled or the Resend settings are incomplete.' : 'Bulk campaigns are disabled or the Resend settings are incomplete.', 409);
  }
}

export function previewFingerprint(copy, telegram, sender) {
  return hash(JSON.stringify([copy, telegramUrl(copy.community_url || telegram), sender]));
}

export function audit(tx, db, adminId, action, targetId, detail, now, type = 'email_campaign') {
  const id = randomUUID();
  tx.create(db.collection('admin_audit_logs').doc(id), { id, admin_user_id: adminId, action: `email_campaign.${action}`,
    target_type: type, target_id: targetId, after_data: JSON.stringify(detail), created_at: nowIso(now) });
}

export function campaignId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new CampaignError('Invalid campaign or operation ID.');
  return value.toLowerCase();
}

export async function enforceRate(db, key, { limit, ms, now }) {
  const ref = db.collection('email_campaign_rate_limits').doc(hash(key));
  await db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    const active = row?.reset_at > now;
    if (active && row.count >= limit) throw new CampaignError('Too many requests. Try again shortly.', 429);
    tx.set(ref, { count: active ? row.count + 1 : 1, reset_at: active ? row.reset_at : now + ms });
  });
}

export function campaignPublic(row, full = false) {
  if (!row) throw new CampaignError('Campaign not found.', 404);
  const { next_work_at, next_chunk, chunk_count, launch_operation, create_actor, create_fingerprint, ...publicData } = row;
  if (!full) delete publicData.content;
  return publicData;
}

function ensureDraft(row, revision) {
  if (!row) throw new CampaignError('Campaign not found.', 404);
  if (row.status !== 'draft') throw new CampaignError('Only an unsent draft can be changed.', 409);
  if (row.revision !== revision) throw new CampaignError('The draft changed. Refresh it before continuing.', 409);
}

export async function saveCampaign(db, input, admin, now) {
  const copy = validateCampaignCopy(input);
  const audience = validateAudience(input.audience);
  const id = campaignId(input.id || input.operation_id);
  const ref = campaignRef(db, id);
  const initial = !input.id;
  const fingerprint = hash(JSON.stringify({ copy, audience }));
  return db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (initial && row) {
      if (row.create_actor === admin && row.create_fingerprint === fingerprint) return campaignPublic(row, true);
      throw new CampaignError('This operation ID has already been used.', 409);
    }
    if (!initial) ensureDraft(row, input.revision);
    const draft = row || { id, status: 'draft', created_by: admin, created_at: nowIso(now), counts: zeroCounts(),
      recipient_count: 0, excluded_count: 0, scheduled_at: null, started_at: null, completed_at: null, revision: 0,
      next_work_at: NEVER, create_actor: admin, create_fingerprint: fingerprint };
    const result = { ...draft, ...copy, audience, revision: draft.revision + 1, updated_at: nowIso(now) };
    tx.set(ref, result);
    audit(tx, db, admin, initial ? 'draft_created' : 'draft_edited', id, { revision: result.revision }, now);
    return campaignPublic(result, true);
  });
}

export async function changeCampaign(db, input, admin, now) {
  const ref = campaignRef(db, campaignId(input.id));
  return db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (!row) throw new CampaignError('Campaign not found.', 404);
    if (input.action === 'cancel') {
      if (row.status === 'cancelled') return campaignPublic(row);
      if (row.status !== 'scheduled') throw new CampaignError('Only scheduled campaigns can be cancelled.', 409);
      const changes = { status: 'cancelled', cancelled_at: nowIso(now), completed_at: nowIso(now), updated_at: nowIso(now), next_work_at: NEVER };
      // Chunk documents contain only approved account IDs and address hashes.
      for (let i = 0; i < row.chunk_count; i++) tx.delete(ref.collection('audience_snapshots').doc(String(i)));
      tx.update(ref, changes);
      audit(tx, db, admin, 'cancelled', row.id, { recipient_count: row.recipient_count }, now);
      return campaignPublic({ ...row, ...changes });
    }
    ensureDraft(row, input.revision);
    tx.delete(ref);
    audit(tx, db, admin, 'draft_deleted', row.id, { revision: row.revision }, now);
    return { deleted: true };
  });
}

export async function duplicateCampaign(db, input, admin, now) {
  const source = (await campaignRef(db, campaignId(input.id)).get()).data();
  if (!source) throw new CampaignError('Campaign not found.', 404);
  // A duplicate is always an unscheduled draft with its own recipient records.
  return saveCampaign(db, { ...source, id: undefined, operation_id: input.operation_id,
    name: `${source.name.slice(0, 93)} (copy)` }, admin, now);
}

export async function launchCampaign(db, auth, input, admin, { now, config }) {
  requireDispatch(config);
  if (input.confirmed !== true) throw new CampaignError('Confirm the audience and content before sending.');
  const id = campaignId(input.id);
  const operation = campaignId(input.operation_id);
  const ref = campaignRef(db, id);
  const saved = (await ref.get()).data();
  if (saved?.launch_operation === operation) return campaignPublic(saved, true);
  ensureDraft(saved, input.revision);
  const copy = validateCampaignCopy(saved, { ready: true });
  const settings = (await settingsRef(db).get()).data() || {};
  const telegram = telegramUrl(copy.community_url || settings.telegram_url);
  if (copy.community_cta && !telegram) throw new CampaignError('Set a Telegram invitation URL before sending.');
  if (input.preview_fingerprint !== previewFingerprint(copy, telegram, config.from)) {
    throw new CampaignError('The reviewed email or sender changed. Refresh the review and confirm again.', 409);
  }
  const scheduled = input.action === 'schedule' ? Date.parse(input.scheduled_at) : now;
  if (!Number.isFinite(scheduled) || input.action === 'schedule' && (scheduled < now + 60_000 || scheduled > now + 366 * 86400000)) {
    throw new CampaignError('Choose a schedule at least one minute ahead and within one year.');
  }
  const audience = await collectAudience(db, auth, saved.audience, { now, mode: config.mode, allowlist: config.allowlist });
  if (!audience.eligible || audience.eligible > AUDIENCE_LIMIT) throw new CampaignError(`Choose between 1 and ${AUDIENCE_LIMIT.toLocaleString()} eligible recipients.`, 422);
  if (audience.fingerprint !== input.audience_fingerprint) throw new CampaignError('Audience membership changed. Refresh the review and confirm again.', 409);
  return db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.launch_operation === operation) return campaignPublic(current, true);
    ensureDraft(current, input.revision);
    let chunkCount = 0;
    for (let offset = 0; offset < audience.recipients.length; offset += AUDIENCE_CHUNK) {
      tx.create(ref.collection('audience_snapshots').doc(String(chunkCount++)), { recipients: audience.recipients.slice(offset, offset + AUDIENCE_CHUNK) });
    }
    const changes = { ...copy, community_url: telegram, sender_address: config.from, status: 'scheduled', scheduled_at: nowIso(scheduled),
      updated_at: nowIso(now), recipient_count: audience.eligible, excluded_count: audience.excluded, next_work_at: scheduled,
      next_chunk: 0, chunk_count: chunkCount, launch_operation: operation, click_tracking: config.clickTracking, open_tracking: config.openTracking };
    tx.update(ref, changes);
    audit(tx, db, admin, input.action === 'schedule' ? 'scheduled' : 'queued', id, { recipients: audience.eligible, scheduled_at: changes.scheduled_at }, now);
    return campaignPublic({ ...current, ...changes }, true);
  });
}

const templateId = value => /^[a-z0-9-]{1,100}$/.test(String(value ?? '')) ? value : null;

export async function readTemplates(db, now) {
  const collection = db.collection('email_templates');
  const marker = db.collection('email_campaign_settings').doc('template_seed');
  const existing = await marker.get();
  if (!existing.exists) await db.runTransaction(async tx => {
    if ((await tx.get(marker)).exists) return;
    const rows = await Promise.all(CAMPAIGN_TEMPLATES.map(item => tx.get(collection.doc(item.id))));
    for (let i = 0; i < rows.length; i++) if (!rows[i].exists) {
      tx.create(rows[i].ref, { ...CAMPAIGN_TEMPLATES[i], built_in: true, revision: 1, created_at: nowIso(now), updated_at: nowIso(now) });
    }
    tx.create(marker, { seeded_at: nowIso(now) });
  });
  return (await collection.orderBy('name').limit(300).get()).docs.map(doc => doc.data());
}

export async function changeTemplate(db, input, admin, now) {
  const collection = db.collection('email_templates');
  const sourceId = input.id ? templateId(input.id) : null;
  if (input.id && !sourceId) throw new CampaignError('Invalid template ID.');
  const create = !sourceId || input.action === 'duplicate-template';
  const id = create ? campaignId(input.operation_id) : sourceId;
  const ref = collection.doc(id);
  return db.runTransaction(async tx => {
    const existing = (await tx.get(ref)).data();
    const source = sourceId && (sourceId === id ? existing : (await tx.get(collection.doc(sourceId))).data());
    if (sourceId && !source) throw new CampaignError('Template not found.', 404);
    if (create && existing) {
      if (existing.created_by === admin) return existing;
      throw new CampaignError('This operation ID has already been used.', 409);
    }
    if (!create && existing.revision !== input.revision) throw new CampaignError('This template changed. Refresh and try again.', 409);
    if (input.action === 'delete-template') {
      if (existing.built_in) throw new CampaignError('Only custom templates can be deleted.', 409);
      tx.delete(ref);
      audit(tx, db, admin, 'template_deleted', id, { revision: existing.revision }, now, 'email_template');
      return { deleted: true };
    }
    const fields = input.action === 'duplicate-template' ? { ...source, name: `${source.name.slice(0, 93)} (copy)` } : input;
    const result = { ...validateCampaignCopy(fields, { template: true }), id, status: 'draft', built_in: existing?.built_in === true,
      created_by: existing?.created_by || admin, created_at: existing?.created_at || nowIso(now), updated_at: nowIso(now), revision: (existing?.revision || 0) + 1 };
    tx.set(ref, result);
    audit(tx, db, admin, 'template_saved', id, { revision: result.revision }, now, 'email_template');
    return result;
  });
}

export async function saveCampaignSettings(db, input, admin, now) {
  const telegram_url = telegramUrl(input.telegram_url);
  return db.runTransaction(async tx => {
    const ref = settingsRef(db);
    tx.set(ref, { telegram_url, updated_by: admin, updated_at: nowIso(now) }, { merge: true });
    audit(tx, db, admin, 'settings_updated', 'settings', { telegram_configured: Boolean(telegram_url) }, now, 'email_campaign_settings');
    return { telegram_url };
  });
}
