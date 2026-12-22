import { affiliateError } from '../../shared/affiliate-program.mjs';

export function referralRewardRulesRef(db) {
  return db.collection('referral_reward_settings').doc('current');
}

export function referralRewardRules(raw = {}) {
  return {
    enabled: raw.enabled ?? true,
    credits: raw.credits ?? 200,
    minimumPurchaseKobo: raw.minimumPurchaseKobo ?? 0,
  };
}

export function validateReferralRewardRules(current, patch) {
  const next = referralRewardRules({ ...current, ...patch });
  if (typeof next.enabled !== 'boolean'
      || !Number.isSafeInteger(next.credits) || next.credits < 1 || next.credits > 1_000_000
      || !Number.isSafeInteger(next.minimumPurchaseKobo) || next.minimumPurchaseKobo < 0
      || next.minimumPurchaseKobo > 100_000_000_000) {
    throw affiliateError('Enter a valid credit reward and minimum purchase amount.');
  }
  return next;
}
