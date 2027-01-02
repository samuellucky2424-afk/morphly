import { hash } from './firebase-store.js';
import { CampaignError, normalizeEmail } from './campaign-copy.js';

const day = 86400000;
export const AUDIENCE_LIMIT = 10000;
export const SEGMENTS = {
  all: ['All eligible users', 'Active registered accounts with verified valid email addresses.'],
  active_7: ['Active in the last 7 days', 'Signed in or generated output in the past 7 days.'],
  active_30: ['Active in the last 30 days', 'Signed in or generated output in the past 30 days.'],
  inactive_7: ['Inactive for 7 days', 'No sign-in or recorded output for at least 7 days since registration.'],
  inactive_30: ['Inactive for 30 days', 'No sign-in or recorded output for at least 30 days since registration.'],
  inactive_60: ['Inactive for 60 days', 'No sign-in or recorded output for at least 60 days since registration.'],
  inactive_90: ['Inactive for 90 days', 'No sign-in or recorded output for at least 90 days since registration.'],
  never_purchased: ['Never purchased credits', 'No successful credit-purchase transaction on record.'],
  purchased: ['Previously purchased credits', 'At least one successful credit purchase, including later refunds.'],
  purchased_inactive: ['Purchasers inactive for 30 days', 'Purchased credits and has no sign-in or recorded output in at least 30 days.'],
  never_streamed: ['No successful stream recorded', 'No confirmed stream output or closed session with recorded usage. Older missing history cannot be inferred.'],
  zero_credits: ['Zero credit balance', 'An existing wallet has a recorded balance of zero.'],
  unused_credits: ['Unused credits', 'An existing wallet has a positive credit balance.'],
  recent: ['Recently registered', 'Accounts registered within the past 7 days. A custom registration range can override this window.'],
  manual: ['Manually selected users', 'Only the selected accounts, subject to the same email eligibility rules.'],
};

export function validUserId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

export function validateAudience(value = {}) {
  const segment = value?.segment ?? 'all';
  if (!Object.hasOwn(SEGMENTS, segment)) throw new CampaignError('Choose a supported recipient segment.');
  const date = (input) => {
    if (!input) return null;
    if (typeof input !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(input)) throw new CampaignError('Enter a valid registration date.');
    const time = Date.parse(input);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== input) throw new CampaignError('Enter a valid registration date.');
    return input;
  };
  const from = date(value?.from);
  const to = date(value?.to);
  if (from && to && from > to) throw new CampaignError('Registration end date must follow the start date.');
  const ids = segment === 'manual' ? value?.user_ids ?? [] : [];
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every(validUserId)) throw new CampaignError('Select up to 500 valid accounts.');
  return { segment, from, to, user_ids: [...new Set(ids)].sort() };
}

const timestamp = value => value?.toMillis?.() ?? (typeof value === 'string' ? Date.parse(value) || 0 : 0);
const max = (...values) => Math.max(0, ...values.map(value => Number(value) || 0));

export function qualifiesForSegment(account, criteria, now) {
  const from = criteria.from ? Date.parse(criteria.from) : 0;
  const until = criteria.to ? Date.parse(criteria.to) + day : Infinity;
  const registered = account.registered;
  if ((from || Number.isFinite(until)) && (!registered || registered < from || registered >= until)) return false;
  const activity = account.activity;
  const inactivity = max(registered, activity);
  const { segment } = criteria;
  if (segment.startsWith('active_')) return activity >= now - Number(segment.slice(7)) * day;
  if (segment.startsWith('inactive_')) return inactivity > 0 && inactivity <= now - Number(segment.slice(9)) * day;
  switch (segment) {
    case 'purchased': return account.purchased;
    case 'never_purchased': return !account.purchased;
    case 'purchased_inactive': return account.purchased && inactivity > 0 && inactivity <= now - 30 * day;
    case 'never_streamed': return !account.streamed;
    case 'zero_credits': return account.credits === 0;
    case 'unused_credits': return account.credits > 0;
    case 'recent': return registered > 0 && (from || Number.isFinite(until) || registered >= now - 7 * day);
    case 'manual': return criteria.user_ids.includes(account.id);
    default: return true;
  }
}

async function scan(query, consume) {
  let next = query.limit(500);
  for (let total = 0; ;) {
    const { docs } = await next.get();
    total += docs.length;
    if (total > 100000) throw new CampaignError('Audience history exceeds the scan limit. Contact operations before sending.', 422);
    for (const doc of docs) consume(doc.data(), doc.id);
    if (docs.length < 500) return;
    next = query.limit(500).startAfter(docs.at(-1));
  }
}

export async function collectAudience(db, auth, criteria, { now = Date.now(), search = '', mode = 'disabled', allowlist = [] } = {}) {
  const segment = criteria.segment;
  const needsActivity = /^(active_|inactive_|purchased_inactive|never_streamed)/.test(segment);
  const needsPurchases = ['purchased', 'never_purchased', 'purchased_inactive'].includes(segment);
  const needsWallet = ['zero_credits', 'unused_credits'].includes(segment);
  const profiles = new Map(), prefs = new Set(), suppressed = new Set(), purchases = new Set(), sessions = new Map(), wallets = new Map();
  const read = (name, fields, consume) => scan(db.collection(name).select(...fields), consume);
  await Promise.all([
    read('users', ['account_status', 'username', 'name'], (row, id) => profiles.set(id, row)),
    read('customer_email_preferences', ['enabled', 'user_id'], (row, id) => { if (row.enabled === false) prefs.add(row.user_id || id); }),
    read('email_suppressions', ['active'], (row, id) => { if (row.active !== false) suppressed.add(id); }),
    needsPurchases && read('transactions', ['user_id', 'type', 'transaction_type', 'status'], row => {
      if ((row.transaction_type || row.type) === 'credit_purchase' && ['success', 'successful', 'completed', 'paid'].includes(String(row.status).toLowerCase())) purchases.add(row.user_id);
    }),
    needsActivity && read('sessions', ['user_id', 'output_started_epoch', 'seconds_used', 'status', 'last_usage_at', 'end_time', 'start_time'], row => {
      if (!(Number(row.output_started_epoch) > 0 || Number(row.seconds_used) > 0 && row.status === 'ended')) return;
      sessions.set(row.user_id, max(sessions.get(row.user_id), timestamp(row.last_usage_at), timestamp(row.end_time), timestamp(row.start_time), (Number(row.output_started_epoch) || 0) * 1000));
    }),
    needsWallet && read('wallets', ['user_id', 'credits'], row => {
      if (row.credits !== null && row.credits !== undefined && Number.isFinite(Number(row.credits))) wallets.set(row.user_id, Number(row.credits));
    }),
  ]);
  const selected = [];
  const blockedAddresses = new Set();
  const restricted = mode === 'test' ? new Set(allowlist) : null;
  let matched = 0, cursor, scanned = 0;
  do {
    const page = await auth.listUsers(1000, cursor);
    cursor = page.pageToken;
    scanned += page.users.length;
    if (scanned > 100000) throw new CampaignError('Audience contains too many accounts to review in one operation.', 422);
    for (const user of page.users) {
      const id = user.uid;
      const profile = profiles.get(id);
      if (!profile) continue;
      const email = normalizeEmail(user.email);
      const address = email ? hash(email) : '';
      if (email && prefs.has(id)) blockedAddresses.add(address);
      const streamed = sessions.has(id);
      const account = { id, registered: timestamp(user.metadata?.creationTime), activity: max(timestamp(user.metadata?.lastSignInTime), sessions.get(id)), streamed, purchased: purchases.has(id), credits: wallets.get(id) };
      if (!qualifiesForSegment(account, criteria, now)) continue;
      const name = String(profile.username || profile.name || user.displayName || '').slice(0, 100);
      if (search && ![email, name.toLowerCase(), id.toLowerCase()].some(value => value.includes(search))) continue;
      matched++;
      if (email && user.emailVerified && !user.disabled && profile.account_status === 'active' && !prefs.has(id) && !suppressed.has(address) && (!restricted || restricted.has(email))) {
        selected.push({ id, address, ...(search ? { name, email } : {}) });
      }
    }
  } while (cursor);
  const unique = new Map();
  for (const row of selected.sort((a, b) => a.id.localeCompare(b.id))) {
    if (!blockedAddresses.has(row.address) && !unique.has(row.address)) unique.set(row.address, row);
  }
  const recipients = [...unique.values()];
  return { recipients, eligible: recipients.length, excluded: matched - recipients.length,
    fingerprint: hash(JSON.stringify(recipients.map(({ id, address }) => [id, address]))) };
}
