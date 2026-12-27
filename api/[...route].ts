// @ts-nocheck
import { handleApiRoute } from '../app/server/api-router.js';

export default async function safeHandleApiRoute(req, res) {
  try {
    return await handleApiRoute(req, res);
  } catch (err) {
    console.error('CRITICAL VERCEL CRASH:', err);
    // Details stay in the server log. A streamed response may already have started.
    if (res.headersSent) return res.end?.();
    return res.status(500).json({ error: 'Internal server error' });
  }
}
