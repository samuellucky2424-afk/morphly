import { hash } from './firebase-store.js';
import { STUDIO_RATE_HALF } from '../shared/offline-studio.js';

export const STUDIO_ACTIVE_LIMIT = 2;
const OPEN = ['starting', 'processing'];
const single = rows => { if (rows.size !== 1) throw new Error('Wallet not found or ambiguous'); return rows.docs[0]; };

// Offline videos are paid up front from the wallet and settled once to the length
// Vidu reports. One ledger row per video always shows its net cost, so a refund
// never appears as newly granted credits.
export function createFirebaseStudioBilling(db, { now = () => Date.now() } = {}) {
  const jobRef = id => db.collection('studio_jobs').doc(id);
  async function wallet(tx, uid) {
    const carryRef = db.collection('realtime_credit_carry').doc(uid);
    const [rows, carry] = await Promise.all([tx.get(db.collection('wallets').where('user_id', '==', uid)), tx.get(carryRef)]);
    const doc = single(rows);
    const available = Number(doc.data().credits) * 2 + Number(carry.data()?.half_credit || 0);
    if (!Number.isSafeInteger(available) || available < 0) throw new Error('Invalid wallet balance');
    return { doc, carryRef, available };
  }
  function pay(tx, uid, jobId, account, available, netHalf, createdAt) {
    const timestamp = new Date(now()).toISOString(), credits = Math.floor(available / 2), id = hash(`studio:${jobId}`);
    tx.update(account.doc.ref, { credits, updated_at: timestamp });
    tx.set(account.carryRef, { user_id: uid, half_credit: available % 2 });
    tx.set(db.collection('wallet_ledger').doc(id), { id, user_id: uid, delta: -netHalf / 2, balance_after: credits,
      entry_type: 'studio_usage', reason: 'Offline video', idempotency_key: `studio:${jobId}`, created_at: createdAt, updated_at: timestamp });
    return timestamp;
  }

  async function reserve({ p_user: uid, p_job: id, p_kind: kind, p_seconds: seconds, p_title: title }) {
    if (!uid || !id || !['avatar', 'edit'].includes(kind) || !Number.isSafeInteger(seconds) || seconds < 1) throw new Error('Invalid video request');
    return db.runTransaction(async tx => {
      const [profile, existing, owned, account] = await Promise.all([tx.get(db.collection('users').doc(uid)), tx.get(jobRef(id)),
        tx.get(db.collection('studio_jobs').where('user_id', '==', uid)), wallet(tx, uid)]);
      if (profile.data()?.account_status !== 'active') throw new Error('Account unavailable');
      if (existing.exists) {
        if (existing.data().user_id !== uid) throw new Error('Video ownership mismatch');
        return { accepted: true, duplicate: true, job: existing.data() };
      }
      const rows = owned.docs.map(doc => doc.data());
      if (rows.some(row => row.status === 'payment_due')) return { accepted: false, reason: 'payment_due' };
      if (rows.filter(row => OPEN.includes(row.status)).length >= STUDIO_ACTIVE_LIMIT) return { accepted: false, reason: 'busy' };
      const held = seconds * STUDIO_RATE_HALF;
      if (account.available < held) return { accepted: false, reason: 'credits', neededCredits: held / 2, credits: account.available / 2 };
      const timestamp = new Date(now()).toISOString();
      pay(tx, uid, id, account, account.available - held, held, timestamp);
      const job = { id, user_id: uid, kind, status: 'starting', title: String(title || '').slice(0, 80), progress: 0,
        hold_seconds: seconds, held_half: held, cost_half: 0, created_at: timestamp, updated_at: timestamp };
      tx.create(jobRef(id), job);
      return { accepted: true, duplicate: false, job, remainingCredits: (account.available - held) / 2 };
    });
  }

  // Safe to repeat: a finished video is never charged or refunded twice. A video
  // that ran longer than was paid for stays locked until the rest can be paid.
  async function settle({ p_user: uid, p_job: id, p_success: success, p_seconds: seconds, p_result: result = {} }) {
    return db.runTransaction(async tx => {
      const [snapshot, account] = await Promise.all([tx.get(jobRef(id)), wallet(tx, uid)]);
      const job = snapshot.data();
      if (!job || job.user_id !== uid) throw new Error('Video ownership mismatch');
      if (![...OPEN, 'payment_due'].includes(job.status)) return { job };
      const billed = success ? Math.max(1, Math.ceil(Number(seconds) || job.hold_seconds)) : 0;
      const cost = billed * STUDIO_RATE_HALF, extra = cost - job.held_half;
      const details = success ? { result_url: result.url || null, cover_url: result.coverUrl || null, result_expires_at: result.expiresAt || null } : {};
      let change;
      if (extra > account.available) {
        change = { ...details, status: 'payment_due', billed_seconds: billed, due_half: extra, progress: 100, updated_at: new Date(now()).toISOString() };
      } else {
        const timestamp = pay(tx, uid, id, account, account.available - extra, cost, job.created_at);
        change = { ...details, status: success ? 'success' : 'failed', billed_seconds: billed, held_half: cost, cost_half: cost, due_half: 0,
          progress: 100, error: success ? null : String(result.error || 'The video could not be made.').slice(0, 300), finished_at: timestamp, updated_at: timestamp };
      }
      tx.update(jobRef(id), change);
      return { job: { ...job, ...change } };
    });
  }
  return { reserve, settle };
}
