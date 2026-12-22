import { randomUUID } from 'node:crypto';
import { DAY_MS, affiliateError, nairaToKobo, normalizeSettings, presentBank, walletView } from '../../shared/affiliate-program.mjs';
import { referralRewardRules, referralRewardRulesRef, validateReferralRewardRules } from './referral-reward-rules.mjs';

const payoutQueue = new Set(['pending', 'approved', 'processing']);
const successful = new Set(['success', 'successful', 'succeeded', 'completed', 'paid', 'verified']);
const categories = new Set(['self_referral', 'duplicate_account', 'suspicious_activity']);
const pageSize = 25;

const dateMs = (value) => typeof value === 'number' ? value : Date.parse(value);
const dateText = (value) => Number.isFinite(dateMs(value)) ? new Date(dateMs(value)).toISOString() : null;
const key = (value) => String(value || '').trim().toLowerCase();
const amount = (value) => Number(value) || 0;
const newest = (a, b) => (dateMs(b.at) || 0) - (dateMs(a.at) || 0) || a.id.localeCompare(b.id);
const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 1500 && !id.includes('/');

function page(rows, requestedPage, size = pageSize) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(pages, Math.max(1, Math.floor(Number(requestedPage)) || 1));
  return { rows: rows.slice((current - 1) * size, current * size), page: current, pages, total: rows.length };
}

function rewardFor(referral, rewardsById, rewardsByReference) {
  const reward = rewardsById.get(referral.reward_transaction_id)
    || rewardsByReference.get(`referral_reward:${referral.referred_user_id}`);
  if (reward && successful.has(key(reward.status))) {
    return { status: 'credited', credits: amount(reward.credits), reason: '', transactionId: reward.id };
  }
  if (reward && ['failed', 'error', 'rejected', 'cancelled', 'canceled'].includes(key(reward.status))) {
    return { status: 'failed', credits: null, reason: 'Reward transaction failed', transactionId: reward.id };
  }
  if (reward) return { status: 'pending', credits: null, reason: 'Reward transaction is awaiting confirmation', transactionId: reward.id };
  if (referral.status === 'rewarded') {
    return { status: 'missing', credits: null, reason: 'Marked rewarded with no matching credit transaction' };
  }
  if (referral.affiliate_program || referral.reward_suppressed_reason === 'affiliate_program') {
    return { status: 'cash_program', credits: null, reason: 'Assigned to the cash commission program' };
  }
  if (referral.status === 'disqualified' || referral.status === 'failed') {
    return { status: referral.status, credits: null, reason: referral.disqualification_reason || 'Referral is ineligible' };
  }
  if (referral.review_state === 'flagged' || (referral.suspicious && referral.review_state !== 'resolved')) {
    return { status: 'pending', credits: null, reason: 'Fraud review required' };
  }
  return { status: 'pending', credits: null, reason: referral.qualified_at ? 'First purchase verified, credits pending' : 'Awaiting first verified purchase' };
}

export function createAffiliateAdminWorkspace(db, { now = Date.now } = {}) {
  const col = (name) => db.collection(name);
  const read = async (query) => (await query.get()).docs.map((doc) => ({ ...doc.data(), id: doc.id }));

  function audit(tx, adminId, action, payload, affiliateId = null) {
    const id = randomUUID();
    const at = now();
    tx.create(col('affiliate_audit').doc(id), { id, actor: adminId, action, payload, affiliate_id: affiliateId, at, created_at: dateText(at) });
  }

  async function reviewReferral(adminId, input) {
    const id = String(input.referralId || '').trim();
    const kind = input.kind;
    const cleared = input.action === 'referral-resolve';
    const category = input.category;
    const reason = String(input.reason || '').trim();
    if (!id || id.includes('/') || id.length > 1500 || !['referral', 'attribution'].includes(kind)
        || (!cleared && !categories.has(category)) || reason.length < 3 || reason.length > 240) {
      throw affiliateError('Provide a referral, review reason and valid category.');
    }
    return db.runTransaction(async (tx) => {
      const target = await tx.get(col(kind === 'referral' ? 'referrals' : 'affiliate_attributions').doc(id));
      if (!target.exists) throw affiliateError('Referral not found', 404);
      const source = target.data();
      const referredUserId = source.referred_user_id || (kind === 'attribution' ? id : null);
      const related = kind === 'referral' && referredUserId
        ? await tx.get(col('affiliate_attributions').doc(referredUserId)) : null;
      const update = {
        review_state: cleared ? 'resolved' : 'flagged',
        review_category: cleared ? source.review_category ?? null : category,
        review_reason: reason,
        reviewed_at: dateText(now()),
        reviewed_by: adminId,
      };
      tx.update(target.ref, update);
      if (related?.exists && related.data().affiliate_id === source.referrer_user_id) tx.update(related.ref, update);
      audit(tx, adminId, cleared ? 'referral.review_resolved' : 'referral.flagged', {
        referralId: id, referredUserId, category: update.review_category, reason,
      }, source.referrer_user_id || source.affiliate_id || null);
      return { reviewState: update.review_state };
    });
  }

  async function saveRewardRules(adminId, patch, { superAdmin } = {}) {
    if (!superAdmin) throw affiliateError('Super admin required', 403);
    const ref = referralRewardRulesRef(db);
    return db.runTransaction(async (tx) => {
      const before = referralRewardRules((await tx.get(ref)).data());
      const next = validateReferralRewardRules(before, patch);
      tx.set(ref, { ...next, updatedBy: adminId, updatedAt: dateText(now()) });
      audit(tx, adminId, 'referral.reward_rules_updated', { before, after: next });
      return { rewardRules: next };
    });
  }

  async function records({ includeWithdrawals = false, affiliateId = '' } = {}) {
    const scoped = (name, field = 'affiliate_id') => affiliateId ? col(name).where(field, '==', affiliateId) : col(name);
    const rewardsQuery = scoped('transactions', 'user_id').where('transaction_type', '==', 'referral_reward');
    const [affiliates, referrals, attributions, rewards, commissions, withdrawals] = await Promise.all([
      affiliateId ? [] : read(col('affiliates')), read(scoped('referrals', 'referrer_user_id')), read(scoped('affiliate_attributions')),
      read(rewardsQuery), read(scoped('affiliate_commissions')),
      includeWithdrawals ? read(scoped('affiliate_withdrawals')) : [],
    ]);
    const participants = new Set([
      ...affiliates.map((row) => row.user_id || row.id),
      ...referrals.flatMap((row) => [row.referrer_user_id, row.referred_user_id]),
      ...attributions.flatMap((row) => [row.affiliate_id, row.referred_user_id || row.id]),
      ...rewards.map((row) => row.user_id),
    ].filter((id) => typeof id === 'string' && id && !id.includes('/')));
    const users = new Map();
    const profileRefs = [...participants].map((id) => col('users').doc(id));
    for (let offset = 0; offset < profileRefs.length; offset += 100) {
      const batch = profileRefs.slice(offset, offset + 100);
      const profiles = await db.getAll(...batch);
      for (const doc of profiles) {
        if (!doc.exists) continue;
        const record = doc.data();
        users.set(doc.id, { id: doc.id, name: record.name || '', email: record.email || '',
          accountStatus: record.account_status || 'unknown', code: record.referral_code || '' });
      }
    }
    const person = (id) => users.get(id) || { id, name: '', email: '', accountStatus: 'unknown', code: '' };
    const emailCounts = new Map();
    for (const user of users.values()) {
      const email = key(user.email);
      if (email) emailCounts.set(email, (emailCounts.get(email) || 0) + 1);
    }
    const attributionByUser = new Map(attributions.map((row) => [row.referred_user_id || row.id, row]));
    const rewardsById = new Map(rewards.map((row) => [row.id, row]));
    const rewardsByReference = new Map(rewards.map((row) => [row.reference, row]));
    const referralCounts = new Map();
    for (const row of referrals) {
      referralCounts.set(row.referred_user_id, (referralCounts.get(row.referred_user_id) || 0) + 1);
    }
    const firstCommission = new Map();
    for (const row of commissions) {
      if (row.status === 'reversed' || !dateText(row.created_at)) continue;
      const identity = `${row.affiliate_id}:${row.referred_user_id}`;
      const previous = firstCommission.get(identity);
      if (!previous || dateMs(row.created_at) < dateMs(previous)) firstCommission.set(identity, row.created_at);
    }
    const linked = new Set();
    function referral(row, kind, attribution) {
      const referred = person(row.referred_user_id || row.id);
      const referrer = person(row.referrer_user_id || row.affiliate_id);
      const signs = [];
      if (referred.id === referrer.id) signs.push('Self-referral');
      if (emailCounts.get(key(referred.email)) > 1) {
        signs.push('Accounts share an email address');
      }
      if (referralCounts.get(referred.id) > 1 || (attribution && attribution.affiliate_id !== referrer.id)) {
        signs.push('Multiple referral records');
      }
      if ((row.suspicious || attribution?.suspicious) && !attribution?.suspicion_cleared) {
        signs.push(row.suspicious_reason || 'Unusual signup activity');
      }
      if (row.refund_warning) signs.push('Qualifying purchase has a refund warning');
      const matchedAttribution = attribution?.affiliate_id === referrer.id ? attribution : null;
      if (kind === 'referral' && matchedAttribution) linked.add(referred.id);
      const affiliateProgram = kind === 'attribution' || Boolean(matchedAttribution) || row.affiliate_program;
      const reviewState = row.review_state || matchedAttribution?.review_state || null;
      const qualifiedAt = dateText(matchedAttribution?.first_purchase_at || row.first_purchase_at
        || firstCommission.get(`${referrer.id}:${referred.id}`)
        || (row.status !== 'disqualified' ? row.qualified_at || row.rewarded_at : null));
      const converted = Boolean(qualifiedAt || (row.status !== 'disqualified' && (row.qualified_purchase_id || row.status === 'rewarded')));
      return {
        id: row.id, kind, referred, referrer, code: row.referral_code_used || row.code_used || referrer.code,
        registeredAt: dateText(row.created_at || row.registered_at),
        qualifiedAt, converted, qualificationStatus: converted ? 'qualified' : row.status === 'disqualified' ? 'disqualified' : 'registered',
        reward: rewardFor({ ...row, affiliate_program: affiliateProgram, review_state: reviewState }, rewardsById, rewardsByReference),
        flags: signs, reviewState, reviewCategory: row.review_category || matchedAttribution?.review_category || null,
        reviewReason: row.review_reason || matchedAttribution?.review_reason || '',
        needsReview: reviewState === 'flagged' || (reviewState !== 'resolved' && signs.length > 0),
        cashHold: Boolean(matchedAttribution?.suspicious && !matchedAttribution.suspicion_cleared),
      };
    }
    const entries = referrals.map((row) => referral(row, 'referral', attributionByUser.get(row.referred_user_id)));
    for (const row of attributions) {
      if (!linked.has(row.referred_user_id || row.id)) entries.push(referral(row, 'attribution', row));
    }
    return { affiliates, entries, rewards, commissions, withdrawals, person, participants };
  }

  function windowFor(preset) {
    const days = preset === '7d' ? 7 : preset === '90d' ? 90 : 30;
    const today = now();
    const start = Math.floor(today / DAY_MS) * DAY_MS - (days - 1) * DAY_MS;
    return { days, start, end: today, contains: (value) => dateMs(value) >= start && dateMs(value) <= today };
  }

  async function dashboard(query, overview = false) {
    const data = await records({ includeWithdrawals: overview });
    const period = windowFor(query.preset);
    const refs = data.entries.filter((row) => period.contains(row.registeredAt));
    const commissions = data.commissions.filter((row) => row.status !== 'reversed' && period.contains(row.created_at));
    const stats = new Map();
    function forAffiliate(id) {
      if (!stats.has(id)) stats.set(id, { referrals: new Set(), conversions: new Set(), commissionKobo: 0 });
      return stats.get(id);
    }
    const series = Array.from({ length: period.days }, (_, i) => ({
      day: dateText(period.start + i * DAY_MS).slice(0, 10), count: 0,
    }));
    const counted = new Set();
    for (const row of refs) {
      const entry = forAffiliate(row.referrer.id);
      entry.referrals.add(row.referred.id);
      if (row.converted) entry.conversions.add(row.referred.id);
      if (!counted.has(row.referred.id)) {
        const bucket = Math.floor((dateMs(row.registeredAt) - period.start) / DAY_MS);
        series[bucket].count += 1;
        counted.add(row.referred.id);
      }
    }
    for (const row of commissions) forAffiliate(row.affiliate_id).commissionKobo += amount(row.amount_kobo);
    const search = key(query.q);
    const affiliates = data.affiliates.map((row) => {
      const id = row.user_id || row.id;
      const profile = data.person(id);
      const activity = forAffiliate(id);
      return {
        id, name: row.name || profile.name, email: row.email || profile.email, status: row.status,
        accountStatus: profile.accountStatus, code: row.code || profile.code, flagged: Boolean(row.flagged),
        flagReason: row.flag_reason || '', rateBpsOverride: row.rate_bps_override ?? null,
        referrals: activity.referrals.size, conversions: activity.conversions.size, commissionKobo: activity.commissionKobo,
      };
    }).filter((row) => !search || key(`${row.name} ${row.email} ${row.code} ${row.id}`).includes(search))
      .filter((row) => !query.status || query.status === 'all'
        || (query.status === 'flagged' ? row.flagged : row.status === query.status))
      .sort((a, b) => b.referrals - a.referrals || b.commissionKobo - a.commissionKobo || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const activity = page(affiliates, query.page, overview ? 5 : pageSize);
    if (!overview) return { activity };
    const waiting = data.withdrawals.filter((row) => payoutQueue.has(row.status));
    return {
      activity, series, totalAffiliates: data.affiliates.length, referredUsers: counted.size,
      referralCredits: data.rewards.filter((row) => successful.has(key(row.status)) && period.contains(row.created_at))
        .reduce((total, row) => total + amount(row.credits), 0),
      earnedKobo: commissions.reduce((total, row) => total + amount(row.amount_kobo), 0),
      paidKobo: data.withdrawals.filter((row) => row.status === 'paid' && period.contains(row.paid_at))
        .reduce((total, row) => total + amount(row.amount_kobo), 0),
      pendingKobo: waiting.reduce((total, row) => total + amount(row.amount_kobo), 0),
      flaggedReferrals: data.entries.filter((row) => row.needsReview).length,
      missingBonuses: data.entries.filter((row) => ['failed', 'missing'].includes(row.reward.status)).length,
    };
  }

  async function listReferrals(query) {
    const { entries } = await records();
    const search = key(query.q);
    const matches = entries.filter((row) => {
      if (query.affiliate && row.referrer.id !== query.affiliate) return false;
      if (query.status === 'review' && !row.needsReview) return false;
      if (query.status === 'missing' && !['missing', 'failed'].includes(row.reward.status)) return false;
      if (query.status && !['all', 'review', 'missing'].includes(query.status) && row.reward.status !== query.status) return false;
      return !search || key(`${row.referrer.name} ${row.referrer.email} ${row.referrer.id} ${row.referred.name} ${row.referred.email} ${row.referred.id} ${row.code}`).includes(search);
    });
    matches.sort((a, b) => (dateMs(b.registeredAt) || 0) - (dateMs(a.registeredAt) || 0) || a.id.localeCompare(b.id));
    return page(matches, query.page);
  }

  async function history(query) {
    const [data, ledger, adjustments] = await Promise.all([
      records(), read(col('affiliate_ledger')), read(col('wallet_ledger').where('entry_type', '==', 'admin_adjustment')),
    ]);
    const rows = [
      ...data.rewards.map((row) => ({
        id: row.id, type: 'referral_reward', person: data.person(row.user_id), at: row.created_at,
        credits: amount(row.credits), status: row.status, reference: row.reference,
      })),
      ...adjustments.filter((row) => data.participants.has(row.user_id)).map((row) => ({
        id: row.id, type: 'credit_adjustment', person: data.person(row.user_id), at: row.created_at,
        credits: amount(row.delta), status: 'recorded', reason: row.reason, actor: row.actor_user_id,
      })),
      ...ledger.map((row) => ({
        id: row.id, type: row.type, person: data.person(row.affiliate_id), at: row.created_at || dateText(row.at),
        kobo: amount(row.amount_kobo), status: 'recorded', reason: row.reason, actor: row.actor,
        reference: row.commission_id || row.withdrawal_id,
      })),
    ];
    const search = key(query.q);
    return page(rows.filter((row) => {
      if (query.status === 'adjustments' && !['admin_adjustment', 'credit_adjustment'].includes(row.type)) return false;
      if (query.status === 'rewards' && row.type !== 'referral_reward') return false;
      if (query.status === 'cash' && (row.kobo == null || row.type === 'admin_adjustment')) return false;
      return !search || key(`${row.person.name} ${row.person.email} ${row.person.id} ${row.reference || ''}`).includes(search);
    }).sort((a, b) => (dateMs(b.at) || 0) - (dateMs(a.at) || 0) || a.id.localeCompare(b.id)), query.page);
  }

  async function affiliateById(id) {
    if (!validId(id)) throw affiliateError('A valid affiliate ID is required.');
    const doc = await col('affiliates').doc(id).get();
    if (!doc.exists) throw affiliateError('Affiliate not found', 404);
    return doc.data();
  }

  async function purchasesFor(userId) {
    if (!validId(userId)) return [];
    const transactions = await read(col('transactions').where('user_id', '==', userId));
    return transactions.filter((row) => (row.transaction_type === 'credit_purchase' || row.type === 'credit_purchase'
      || (row.package_id && ['purchase', 'payment'].includes(row.type)))
      && (successful.has(key(row.status)) || !row.status || ['refunded', 'partially_refunded'].includes(key(row.status))));
  }

  function profileSeries(entries, commissions, interval) {
    const end = new Date(now());
    const midnight = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
    const weeklyStart = midnight - (end.getUTCDay() + 6) % 7 * DAY_MS;
    const monthly = interval === 'monthly';
    const weekly = interval === 'weekly';
    const days = weekly ? 7 : 1;
    const length = weekly || monthly ? 12 : 30;
    const start = weekly ? weeklyStart : midnight;
    const starts = Array.from({ length: length + 1 }, (_, index) => {
      const offset = index - length + 1;
      return monthly ? Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + offset, 1) : start + offset * days * DAY_MS;
    });
    const series = starts.slice(0, -1).map((at) => ({ day: dateText(at).slice(0, 10), count: 0, revenueKobo: 0, commissionKobo: 0 }));
    const indexFor = (date) => {
      const at = dateMs(date);
      return series.findIndex((_, index) => at >= starts[index] && at < starts[index + 1] && at <= end.getTime());
    };
    for (const entry of entries) {
      const bucket = series[indexFor(entry.qualifiedAt)];
      if (bucket) bucket.count += 1;
    }
    for (const row of commissions) {
      const bucket = series[indexFor(row.created_at)];
      if (!bucket) continue;
      bucket.revenueKobo += amount(row.purchase_kobo);
      bucket.commissionKobo += amount(row.amount_kobo);
    }
    return series;
  }

  function distinctReferrals(entries) {
    const customers = new Map();
    for (const entry of entries) {
      const previous = customers.get(entry.referred.id);
      if (!previous) {
        customers.set(entry.referred.id, entry);
        continue;
      }
      const base = entry.needsReview && !previous.needsReview ? entry : previous;
      const firstDate = (a, b) => [a, b].filter(Boolean).sort()[0] || null;
      const converted = previous.converted || entry.converted;
      customers.set(entry.referred.id, {
        ...base,
        registeredAt: firstDate(previous.registeredAt, entry.registeredAt),
        qualifiedAt: firstDate(previous.qualifiedAt, entry.qualifiedAt),
        converted, qualificationStatus: converted ? 'qualified' : base.qualificationStatus,
        cashHold: Boolean(previous.cashHold || entry.cashHold),
        flags: [...new Set([...previous.flags, ...entry.flags])],
      });
    }
    return [...customers.values()];
  }

  async function profileActivity(affiliateId, data, query) {
    const referralIds = new Set(data.entries.filter((row) => row.kind === 'referral').map((row) => row.id));
    const [ledger, audit, referralAudit, disqualifications, flags, resolutions, creditAdjustments, payoutViews, payoutExports] = await Promise.all([
      read(col('affiliate_ledger').where('affiliate_id', '==', affiliateId)),
      read(col('affiliate_audit').where('affiliate_id', '==', affiliateId)),
      read(col('referral_audit_logs').where('referrer_user_id', '==', affiliateId)),
      read(col('admin_audit_logs').where('target_type', '==', 'referral')),
      read(col('affiliate_audit').where('action', '==', 'referral.flagged')),
      read(col('affiliate_audit').where('action', '==', 'referral.review_resolved')),
      read(col('wallet_ledger').where('user_id', '==', affiliateId).where('entry_type', '==', 'admin_adjustment')),
      read(col('affiliate_audit').where('action', '==', 'withdrawal.queue_viewed')),
      read(col('affiliate_audit').where('action', '==', 'withdrawal.csv_exported')),
    ]);
    const payoutIds = new Set(data.withdrawals.map((row) => row.id));
    const payoutAccess = [...payoutViews, ...payoutExports].flatMap((row) => {
      if (row.affiliate_id) return [];
      const ids = (row.payload?.withdrawalIds || []).filter((id) => payoutIds.has(id));
      return ids.length ? [{ ...row, payload: { withdrawalIds: ids, count: ids.length, bankDetailsRevealed: row.payload.bankDetailsRevealed } }] : [];
    });
    const linkedAudit = [...flags, ...resolutions].filter((row) => !row.affiliate_id
      && data.entries.some((item) => item.id === row.payload?.referralId));
    const events = [
      ...[...audit, ...linkedAudit, ...payoutAccess].map((row) => ({
        id: row.id, at: dateText(row.created_at || row.at), action: row.action, actor: row.actor,
        source: 'audit', detail: row.payload || {},
      })),
      ...referralAudit.map((row) => ({
        id: row.id, at: dateText(row.created_at), action: row.action, actor: row.actor || 'system',
        source: 'audit', detail: { referredUserId: row.referred_user_id, metadata: row.metadata },
      })),
      ...disqualifications.filter((row) => referralIds.has(row.target_id)).map((row) => ({
        id: row.id, at: dateText(row.created_at), action: row.action, actor: row.admin_user_id,
        source: 'audit', detail: { reason: row.reason, referralId: row.target_id },
      })),
      ...ledger.map((row) => ({
        id: row.id, at: dateText(row.created_at || row.at), action: row.type, actor: row.actor || 'system',
        source: 'ledger', kobo: row.amount_kobo, detail: { reason: row.reason, reference: row.commission_id || row.withdrawal_id },
      })),
      ...creditAdjustments.map((row) => ({
        id: row.id, at: dateText(row.created_at), action: 'credit_adjustment', actor: row.actor_user_id,
        source: 'ledger', credits: row.delta, detail: { reason: row.reason },
      })),
      ...data.rewards.map((row) => ({
        id: row.id, at: dateText(row.created_at), action: 'referral_credit_reward', actor: 'system',
        source: 'ledger', credits: row.credits, detail: { reference: row.reference, status: row.status },
      })),
    ];
    return page(events.filter((row) => !query.status || query.status === 'all' || row.source === query.status).sort(newest), query.page);
  }

  async function profile(query) {
    const id = query.affiliate;
    const affiliate = await affiliateById(id);
    const section = ['referrals', 'activity'].includes(query.section) ? query.section : 'payouts';
    const [data, profileSnap, walletSnap, banks, creditWallets] = await Promise.all([
      records({ affiliateId: id, includeWithdrawals: section !== 'referrals' }), col('users').doc(id).get(),
      col('affiliate_wallets').doc(id).get(), read(col('affiliate_bank_accounts').where('affiliate_id', '==', id)),
      read(col('wallets').where('user_id', '==', id)),
    ]);
    const account = profileSnap.data();
    const currentBank = banks.find((row) => row.active);
    const entries = distinctReferrals(data.entries);
    const commissions = data.commissions.filter((row) => row.status !== 'reversed');
    const stats = {
      totalReferrals: entries.length, qualifiedReferrals: entries.filter((row) => row.converted).length,
      reviewedReferrals: entries.filter((row) => row.needsReview || row.cashHold).length,
      revenueKobo: commissions.reduce((total, row) => total + amount(row.purchase_kobo), 0),
      commissionKobo: commissions.reduce((total, row) => total + amount(row.amount_kobo), 0),
    };
    let result;
    if (section === 'referrals') {
      const search = key(query.q);
      const matches = entries.filter((row) => (query.status !== 'review' || row.needsReview || row.cashHold)
        && (!search || key(`${row.referred.name} ${row.referred.email} ${row.referred.id} ${row.code}`).includes(search)));
      matches.sort((a, b) => (dateMs(b.registeredAt) || 0) - (dateMs(a.registeredAt) || 0) || a.id.localeCompare(b.id));
      const commissionByUser = new Map();
      for (const row of commissions) commissionByUser.set(row.referred_user_id,
        (commissionByUser.get(row.referred_user_id) || 0) + amount(row.amount_kobo));
      result = page(matches, query.page);
      result.rows = await Promise.all(result.rows.map(async (row) => {
        const purchases = await purchasesFor(row.referred.id);
        return { ...row, purchaseCount: purchases.length, commissionKobo: commissionByUser.get(row.referred.id) || 0 };
      }));
    } else if (section === 'activity') {
      result = await profileActivity(id, data, query);
    } else {
      result = page(data.withdrawals.map((row) => ({
        id: row.id, at: dateText(row.created_at), status: row.status, amountKobo: row.amount_kobo, transferRef: row.transfer_ref || null,
      })).sort(newest), query.page);
    }
    return {
      affiliate: { id, name: affiliate.name || account?.name || '', email: affiliate.email || account?.email || '',
        status: affiliate.status, code: affiliate.code || account?.referral_code || '', flagged: Boolean(affiliate.flagged),
        flagReason: affiliate.flag_reason || '', rateBpsOverride: affiliate.rate_bps_override ?? null },
      account: account ? { name: account.name, email: account.email, status: account.account_status,
        registeredAt: dateText(account.created_at), credits: creditWallets.length === 1 ? creditWallets[0].credits : null } : null,
      wallet: walletView(walletSnap.data()), stats, result,
      series: profileSeries(entries, commissions, query.interval),
      bank: currentBank ? { ...presentBank(currentBank), accountName: currentBank.account_name || '' } : null,
    };
  }

  async function profilePurchases(query) {
    const { affiliate: id, customer } = query;
    await affiliateById(id);
    if (!validId(customer)) throw affiliateError('A valid referred user is required.');
    const [referrals, attribution] = await Promise.all([
      read(col('referrals').where('referred_user_id', '==', customer)), col('affiliate_attributions').doc(customer).get(),
    ]);
    const ownsReferral = referrals.some((row) => row.referrer_user_id === id) || attribution.data()?.affiliate_id === id;
    if (!ownsReferral) throw affiliateError('Referral not found for this affiliate', 404);
    const [transactions, commissions] = await Promise.all([
      purchasesFor(customer), read(col('affiliate_commissions').where('referred_user_id', '==', customer)),
    ]);
    const byPayment = new Map();
    const byReference = new Map();
    for (const row of commissions.filter((item) => item.affiliate_id === id)) {
      if (row.payment_tx_id) byPayment.set(row.payment_tx_id, row);
      if (row.reference) byReference.set(row.reference, row);
    }
    return page(transactions.map((row) => {
      const gatewayId = row.payment_gateway && row.gateway_transaction_id ? `${row.payment_gateway}:${row.gateway_transaction_id}` : null;
      const commission = byPayment.get(row.id) || byPayment.get(gatewayId) || byReference.get(row.reference);
      return {
        id: row.id, at: dateText(row.verified_at || row.created_at), packageName: row.package_name_snapshot || '',
        amountKobo: nairaToKobo(row.amount_naira ?? row.amount), reference: row.reference || null,
        status: row.refund_status && row.refund_status !== 'none' ? row.refund_status : row.status || 'success',
        commissionKobo: commission?.amount_kobo ?? null, commissionStatus: commission?.status ?? null,
      };
    }).sort(newest), query.page);
  }

  async function revealBank(adminId, id) {
    await affiliateById(id);
    return db.runTransaction(async (tx) => {
      const rows = await tx.get(col('affiliate_bank_accounts').where('affiliate_id', '==', id));
      const bank = rows.docs.find((doc) => doc.data().active);
      if (!bank) throw affiliateError('No payout account on file', 404);
      audit(tx, adminId, 'bank.revealed', { bankId: bank.id }, id);
      return { bank: presentBank(bank.data(), { reveal: true }) };
    });
  }

  return {
    dashboard, listReferrals, reviewReferral, saveRewardRules, history, profile, profilePurchases, revealBank,
    readRewardRules: async () => referralRewardRules((await referralRewardRulesRef(db).get()).data()),
    cashCommissionsEnabled: async () => normalizeSettings((await col('affiliate_settings').doc('current').get()).data()).commissionsEnabled,
  };
}
