// @ts-nocheck
import { requireAdminContext } from '../../../shared/admin-auth.js';
import { supabaseAdmin, supabaseAdminConfigError } from '../supabase-admin.js';
import { firebaseDb } from '../firebase-admin.js';
import { createAffiliateService } from '../affiliate-service.mjs';
import { createAffiliateAdminWorkspace } from '../affiliate-admin-workspace.mjs';
import { assertAffiliateOrigin, assertJsonPost } from '../affiliate-http.mjs';

function send(res, status, body) {
  res.status(status).json(body);
}

export function createAdminAffiliateHandler({ supabaseAdmin: admin, db }) {
  const service = () => createAffiliateService(db);
  const workspace = () => createAffiliateAdminWorkspace(db);
  return async function adminAffiliateHandler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Authorization');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (!['GET', 'POST'].includes(req.method)) return send(res, 405, { error: 'Method not allowed' });
    if (!admin || !db) return send(res, 503, { error: supabaseAdminConfigError || 'Affiliate admin is not configured' });
    try {
      assertAffiliateOrigin(req);
      assertJsonPost(req);
    } catch (error) {
      return send(res, error.status || 403, { error: 'Admin access required' });
    }
    const context = await requireAdminContext(req, res, admin);
    if (!context) return;
    const adminId = context.user.id;
    const superAdmin = context.admin.role === 'super_admin';
    const action = String(req.body?.action || req.query?.view || 'overview').trim();
    try {
      const api = service();
      if (req.method === 'GET' && (action === 'overview' || action === 'summary')) {
        return res.json({ role: context.admin.role, ...(await api.overview()), manualPayouts: true, autoPayoutsAvailable: false });
      }
      if (req.method === 'GET' && ['dashboard', 'activity', 'referrals', 'history'].includes(action)) {
        const adminWorkspace = workspace();
        const query = req.query || {};
        const data = action === 'referrals' ? await adminWorkspace.listReferrals(query)
          : action === 'history' ? await adminWorkspace.history(query)
          : await adminWorkspace.dashboard(query, action === 'dashboard');
        return res.json({ role: context.admin.role, ...data });
      }
      if (req.method === 'GET' && action === 'profile') {
        return res.json({ role: context.admin.role, ...(await workspace().profile(req.query || {})) });
      }
      if (req.method === 'GET' && action === 'profile-purchases') {
        return res.json(await workspace().profilePurchases(req.query || {}));
      }
      if (req.method === 'GET' && action === 'profile-payout') {
        const payout = await api.profileWithdrawal(adminId, String(req.query?.affiliate || ''), String(req.query?.withdrawal || ''));
        return res.json({ payout });
      }
      if (action === 'affiliates') return res.json({ role: context.admin.role, affiliates: await api.listAffiliates(req.query?.q || req.body?.q || '') });
      if (action === 'commissions') return res.json({ role: context.admin.role, commissions: await api.listCommissions() });
      if (action === 'withdrawals') {
        const rows = await api.listWithdrawals({
          adminId,
          reveal: true,
          status: req.query?.status || req.body?.status || 'all',
          search: req.query?.q || req.body?.q || '',
        });
        return res.json({ role: context.admin.role, manualPayouts: true, autoPayoutsAvailable: false, withdrawals: rows,
          cashCommissionsEnabled: await workspace().cashCommissionsEnabled() });
      }
      if (action === 'withdrawals-csv') {
        const rows = await api.listWithdrawals({
          adminId,
          reveal: true,
          status: req.query?.status || 'all',
          search: req.query?.q || '',
          auditAction: 'withdrawal.csv_exported',
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="morphly-affiliate-withdrawals.csv"');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.statusCode = 200;
        return res.end(api.withdrawalsCsv(rows));
      }
      if (action === 'analytics') {
        return res.json({ role: context.admin.role, ...(await api.analytics({ preset: req.query?.preset || req.body?.preset || '30d', from: req.query?.from || req.body?.from, to: req.query?.to || req.body?.to })) });
      }
      if (action === 'settings' && req.method === 'GET') {
        const [settings, rewardRules] = await Promise.all([api.readSettings(), workspace().readRewardRules()]);
        return res.json({ role: context.admin.role, settings, rewardRules, autoPayoutsAvailable: false });
      }
      if (action === 'audit') return res.json({ role: context.admin.role, audit: await api.listAudit() });
      if (req.method !== 'POST') return send(res, 404, { error: 'Admin route not found' });
      if (action === 'approve') return res.json(await api.approve(adminId, String(req.body?.affiliateId || '')));
      if (action === 'reject') return res.json(await api.reject(adminId, String(req.body?.affiliateId || ''), req.body?.reason));
      if (action === 'suspend' || action === 'activate') {
        return res.json(await api.setStatus(adminId, String(req.body?.affiliateId || ''), action === 'suspend' ? 'suspended' : 'active', req.body?.reason));
      }
      if (action === 'flag') return res.json(await api.flag(adminId, String(req.body?.affiliateId || ''), req.body?.reason));
      if (action === 'clear-flag') return res.json(await api.clearFlag(adminId, String(req.body?.affiliateId || '')));
      if (action === 'clear-suspicion') return res.json(await api.clearSuspicion(adminId, String(req.body?.referredUserId || '')));
      if (action === 'referral-flag' || action === 'referral-resolve') {
        return res.json(await workspace().reviewReferral(adminId, { ...req.body, action }));
      }
      if (action === 'reward-rules') return res.json(await workspace().saveRewardRules(adminId, req.body?.rules, { superAdmin }));
      if (action === 'profile-reveal-bank') return res.json(await workspace().revealBank(adminId, req.body?.affiliateId));
      if (action === 'profile-reveal-payout') {
        const payout = await api.profileWithdrawal(adminId, String(req.body?.affiliateId || ''), String(req.body?.withdrawalId || ''), { reveal: true });
        return res.json({ payout });
      }
      if (action === 'rate') {
        if (!superAdmin) return send(res, 403, { error: 'Super admin required' });
        return res.json(await api.setFutureRate(adminId, String(req.body?.affiliateId || ''), req.body?.rateBps));
      }
      if (action === 'verify-bank') return res.json(await api.verifyBankAccount(adminId, String(req.body?.bankId || '')));
      if (action === 'refund') return res.json(await api.refundPayment({ paymentTxId: req.body?.paymentTxId, reference: req.body?.reference, adminId, reason: req.body?.reason }));
      if (action === 'adjust') return res.json(await api.adjustWallet(adminId, String(req.body?.affiliateId || ''), req.body?.amountKobo,
        req.body?.reason, { superAdmin, operationKey: req.body?.operationKey }));
      if (action === 'settings') return res.json(await api.updateSettings(adminId, req.body?.settings || req.body || {}, { superAdmin }));
      if (action === 'withdrawal-approve') return res.json(await api.decideWithdrawal(adminId, String(req.body?.withdrawalId || ''), 'approve'));
      if (action === 'withdrawal-processing') return res.json(await api.decideWithdrawal(adminId, String(req.body?.withdrawalId || ''), 'processing'));
      if (action === 'withdrawal-transfer') return res.json(await api.decideWithdrawal(adminId, String(req.body?.withdrawalId || ''), 'transfer', { transferRef: req.body?.transferRef }));
      if (action === 'withdrawal-paid') return res.json(await api.decideWithdrawal(adminId, String(req.body?.withdrawalId || ''), 'paid', { transferRef: req.body?.transferRef }));
      if (action === 'withdrawal-reject') return res.json(await api.decideWithdrawal(adminId, String(req.body?.withdrawalId || ''), 'reject', { reason: req.body?.reason }));
      if (action === 'withdrawal-fail') return res.json(await api.decideWithdrawal(adminId, String(req.body?.withdrawalId || ''), 'fail', { reason: req.body?.reason }));
      return send(res, 404, { error: 'Admin route not found' });
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) {
        try { console.error('[affiliate-admin] request failed'); } catch { /* ignore */ }
      }
      return send(res, status, { error: status >= 500 ? 'Unable to complete that request' : error.message });
    }
  };
}

export const ADMIN_AFFILIATE_ACTIONS = [
  'overview', 'affiliates', 'commissions', 'withdrawals', 'withdrawals-csv', 'analytics', 'settings', 'audit',
  'dashboard', 'activity', 'referrals', 'history', 'referral-flag', 'referral-resolve', 'reward-rules',
  'profile', 'profile-purchases', 'profile-payout', 'profile-reveal-bank', 'profile-reveal-payout',
  'approve', 'reject', 'suspend', 'activate', 'flag', 'clear-flag', 'clear-suspicion', 'rate', 'verify-bank',
  'refund', 'adjust', 'withdrawal-approve', 'withdrawal-processing', 'withdrawal-transfer', 'withdrawal-paid',
  'withdrawal-reject', 'withdrawal-fail',
];

export default createAdminAffiliateHandler({ supabaseAdmin, db: firebaseDb });
