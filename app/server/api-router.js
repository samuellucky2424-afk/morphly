// @ts-nocheck
import { createAdminHandler } from './admin-handler.js';
import { applyApiCors } from './api-cors.js';
import { createEngagementHandler } from './api/customer-engagement.js';
import { createCampaignAdminHandler, createCampaignUnsubscribeHandler, createCampaignWebhookHandler, createCampaignWorkerHandler } from './api/email-campaigns.js';
import creditPackagesHandler from './api/credit-packages.js';
import endSessionHandler from './api/end-session.js';
import ensureUserWalletHandler from './api/ensure-user-wallet.js';
import accountHandler from './api/account.js';
import bachsWebhookHandler from './api/bachs-webhook.js';
import flutterwaveWebhookHandler from './api/flutterwave-webhook.js';
import heartbeatHandler from './api/heartbeat.js';
import publicConfigHandler from './api/public-config.js';
import rateHandler from './api/rate.js';
import referralCodeHandler from './api/referral-code.js';
import referralsHandler from './api/referrals.js';
import sessionStatusHandler from './api/session-status.js';
import startSessionHandler from './api/start-session.js';
import verifyPaymentHandler from './api/verify-payment.js';
import initiateFlutterwavePaymentHandler from './api/initiate-flutterwave-payment.js';
import initiateCryptoPaymentHandler from './api/initiate-crypto-payment.js';
import verifyCryptoPaymentHandler from './api/verify-crypto-payment.js';
import ivorypayWebhookHandler from './api/ivorypay-webhook.js';
import versionHandler from './api/version.js';
import walletHandler from './api/wallet.js';
import telemetryHandler, { errorLogHandler } from './api/telemetry.js';
import firebaseRegisterHandler from './api/firebase-register.js';
import affiliateHandler from './api/affiliate.js';
import adminAffiliatesHandler from './api/admin-affiliates.js';
import paymentSweepHandler from './api/payment-sweep.js';
import { createVoiceHandler } from './api/voice.js';
import { createStudioHandler } from './api/studio.js';

const routeHandlers = {
  'firebase-register': firebaseRegisterHandler,
  feedback: createEngagementHandler('feedback'),
  announcements: createEngagementHandler('announcements'),
  'admin-engagement': createEngagementHandler('admin-engagement'),
  'admin-email-campaigns': createCampaignAdminHandler(),
  'campaign-unsubscribe': createCampaignUnsubscribeHandler(),
  'resend-campaign-webhook': createCampaignWebhookHandler(),
  'email-campaign-worker': createCampaignWorkerHandler(),
  'email-preferences': createEngagementHandler('email-preferences'),
  'engagement-cron': createEngagementHandler('engagement-cron'),
  account: accountHandler,
  'admin-audit-log': createAdminHandler('audit-log'),
  'admin-credit-packages': createAdminHandler('credit-packages'),
  'admin-me': createAdminHandler('me'),
  'admin-overview': createAdminHandler('overview'),
  'admin-referrals': createAdminHandler('referrals'),
  'admin-users': createAdminHandler('users'),
  'admin-transactions': createAdminHandler('transactions'),
  'admin-usage': createAdminHandler('usage'),
  'admin-logs': createAdminHandler('logs'),
  'admin-affiliates': adminAffiliatesHandler,
  affiliate: affiliateHandler,
  'credit-packages': creditPackagesHandler,
  'end-session': endSessionHandler,
  'ensure-user-wallet': ensureUserWalletHandler,
  'bachs-webhook': bachsWebhookHandler,
  'flutterwave-webhook': flutterwaveWebhookHandler,
  heartbeat: heartbeatHandler,
  'public-config': publicConfigHandler,
  rate: rateHandler,
  'referral-code': referralCodeHandler,
  referrals: referralsHandler,
  'session-status': sessionStatusHandler,
  'start-session': startSessionHandler,
  'verify-payment': verifyPaymentHandler,
  'payment-sweep': paymentSweepHandler,
  'initiate-flutterwave-payment': initiateFlutterwavePaymentHandler,
  'flutterwave-payment-return': initiateFlutterwavePaymentHandler,
  'initiate-crypto-payment': initiateCryptoPaymentHandler,
  'verify-crypto-payment': verifyCryptoPaymentHandler,
  'ivorypay-webhook': ivorypayWebhookHandler,
  version: versionHandler,
  wallet: walletHandler,
  telemetry: telemetryHandler,
  'error-log': errorLogHandler,
  'voice-voices': createVoiceHandler('voices'),
  'voice-clone': createVoiceHandler('clone'),
  'voice-convert': createVoiceHandler('convert'),
  'voice-delete': createVoiceHandler('delete'),
  'voice-session': createVoiceHandler('session'),
  'studio-upload': createStudioHandler('upload'),
  'studio-upload-finish': createStudioHandler('upload-finish'),
  'studio-start': createStudioHandler('start'),
  'studio-jobs': createStudioHandler('jobs'),
};

function normalizeRouteSegment(value) {
  if (Array.isArray(value)) {
    return value.map(normalizeRouteSegment).filter(Boolean).join('/');
  }

  if (typeof value === 'string') {
    return value.trim().replace(/^\/+|\/+$/g, '');
  }

  return '';
}

function getRouteName(req) {
  const queryRoute = normalizeRouteSegment(req.query?.route);
  if (queryRoute) {
    return queryRoute;
  }

  const requestUrl = req.originalUrl || req.url || '/';
  const url = new URL(requestUrl, 'http://localhost');
  return url.pathname.replace(/^\/api\/?/, '').replace(/^\/+|\/+$/g, '');
}

async function parseRequestBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }

  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }

  if (Buffer.isBuffer(req.body)) {
    try {
      return JSON.parse(req.body.toString('utf8'));
    } catch {
      return {};
    }
  }

  if (req.readable && typeof req.on === 'function' && ['POST', 'PUT', 'PATCH'].includes(req.method)) {
    try {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBuffer = Buffer.concat(chunks);
      if (!req.rawBody) {
        req.rawBody = rawBuffer;
      }
      const rawText = rawBuffer.toString('utf8');
      if (rawText.trim()) {
        return JSON.parse(rawText);
      }
    } catch {
      return {};
    }
  }

  return req.body || {};
}

export async function handleApiRoute(req, res) {
  const routeName = getRouteName(req);
  const routeHandler = routeHandlers[routeName];

  if (applyApiCors(req, res)) return;

  if (!routeHandler) {
    return res.status(404).json({ error: 'API route not found' });
  }

  if (routeName === 'resend-campaign-webhook') return routeHandler(req, res);
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    req.body = await parseRequestBody(req);
  } else if (!req.body) {
    req.body = {};
  }

  return routeHandler(req, res);
}

export default handleApiRoute;
