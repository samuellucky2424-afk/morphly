// @ts-nocheck
import { firebaseDb } from '../firebase-admin.js';
import { cronAuthorized } from '../customer-engagement.js';
import { sweepPendingCheckouts } from '../payment-checkouts.js';
import { reconcileAffiliateCommissions } from '../affiliate-payment-hook.mjs';
import { supabaseAdmin } from '../supabase-admin.js';
import { sweepStudioJobs } from '../offline-studio.js';
import { getViduStudio } from './studio.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!cronAuthorized(req.headers?.authorization, process.env.CRON_SECRET)) return res.status(401).json({ error: 'Unauthorized' });
  if (!firebaseDb) return res.status(503).json({ error: 'Checkout storage is not configured' });
  const secretKey = process.env.FLUTTERWAVE_SECRET_KEY;
  try {
    // Without a Flutterwave key only Bachs checkouts are settled.
    const summary = await sweepPendingCheckouts(firebaseDb, { secretKey });
    let affiliateReconcile = null;
    try { affiliateReconcile = await reconcileAffiliateCommissions(firebaseDb); } catch { affiliateReconcile = { failed: true }; }
    let studio = null;
    const vidu = getViduStudio();
    if (supabaseAdmin && vidu) try { studio = await sweepStudioJobs(supabaseAdmin, vidu); } catch { studio = { failed: true }; }
    return res.json({ ...summary, affiliateReconcile, studio });
  } catch {
    return res.status(500).json({ error: 'Payment sweep failed' });
  }
}
