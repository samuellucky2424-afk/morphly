// @ts-nocheck
import crypto from 'crypto';
import { sandboxPayments, createSandboxPayment } from '../firebase-sandbox-payment.js';
import { createCheckoutRecord, settleUserPendingCheckouts } from '../payment-checkouts.js';
import { firebaseAdmin, firebaseAdminConfigError, firebaseDb } from '../firebase-admin.js';
import { logErrorEvent, logRequestEvent } from '../../../shared/backend-logger.js';
import { authenticateRequestUser } from '../../../shared/admin-auth.js';
import { createPaymentQuote, enabledPaymentMarkets, readPaymentQuote } from '../payment-quotes.js';
import { createBachsSession, getBachsKey } from '../bachs-payment.js';

function getHeader(req, name) {
  const value = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function resolveRequestOrigin(req) {
  const forwardedHost = String(getHeader(req, 'x-forwarded-host') || getHeader(req, 'host') || '')
    .split(',')[0]
    .trim();
  const forwardedProtocol = String(getHeader(req, 'x-forwarded-proto') || (req.socket?.encrypted ? 'https' : 'http'))
    .split(',')[0]
    .trim();

  try {
    const requestOrigin = new URL(forwardedHost ? `${forwardedProtocol}://${forwardedHost}` : '');
    if (['http:', 'https:'].includes(requestOrigin.protocol)) return requestOrigin.origin;
  } catch {
    // Handled by the configuration error below.
  }

  const error = new Error('Unable to determine the Flutterwave checkout return URL');
  error.code = 'BACHS_CONFIGURATION_ERROR';
  throw error;
}

function resolveFlutterwaveRedirectUrl(req) {
  return new URL('/api/flutterwave-payment-return', resolveRequestOrigin(req)).toString();
}

function getQueryParameter(req, name) {
  const value = req.query?.[name];
  if (Array.isArray(value)) return value[0];
  if (value != null) return value;

  try {
    const requestUrl = new URL(req.originalUrl || req.url || '/', resolveRequestOrigin(req));
    return requestUrl.searchParams.get(name);
  } catch {
    return null;
  }
}

function normalizeReturnValue(value, maxLength = 160) {
  return String(value || '').trim().slice(0, maxLength);
}

function resolveFrontendReturnUrl(req, paymentReturn) {
  let appOrigin;
  try {
    const configuredAppUrl = new URL(String(process.env.VITE_PUBLIC_APP_URL || ''));
    appOrigin = ['http:', 'https:'].includes(configuredAppUrl.protocol)
      ? configuredAppUrl.origin
      : resolveRequestOrigin(req);
  } catch {
    appOrigin = resolveRequestOrigin(req);
  }

  const fallbackUrl = new URL(appOrigin);
  if (paymentReturn.status) fallbackUrl.searchParams.set('status', paymentReturn.status);
  if (paymentReturn.reference) fallbackUrl.searchParams.set('tx_ref', paymentReturn.reference);
  if (paymentReturn.transactionId) fallbackUrl.searchParams.set('transaction_id', paymentReturn.transactionId);
  fallbackUrl.hash = '/subscription';
  return fallbackUrl.toString();
}

function handleFlutterwaveReturn(req, res) {
  const paymentReturn = {
    type: 'morphly:flutterwave-return',
    status: normalizeReturnValue(getQueryParameter(req, 'status'), 32).toLowerCase(),
    reference: normalizeReturnValue(getQueryParameter(req, 'tx_ref')),
    transactionId: normalizeReturnValue(getQueryParameter(req, 'transaction_id'), 64),
  };
  const fallbackUrl = resolveFrontendReturnUrl(req, paymentReturn);
  const nonce = crypto.randomBytes(18).toString('base64');
  const serializedReturn = JSON.stringify(paymentReturn).replace(/</g, '\\u003c');
  const serializedFallbackUrl = JSON.stringify(fallbackUrl).replace(/</g, '\\u003c');

  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'`,
  );

  return res.status(200).send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Returning to Morphly</title>
    <style>body{margin:0;background:#0a0a0c;color:#f4f4f5;font:16px system-ui;display:grid;place-items:center;min-height:100vh}p{max-width:32rem;text-align:center;padding:2rem}</style>
  </head>
  <body>
    <p>Payment response received. Returning you to Morphly&hellip;</p>
    <script nonce="${nonce}">
      (() => {
        const paymentReturn = ${serializedReturn};
        const fallbackUrl = ${serializedFallbackUrl};
        let delivered = false;
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(paymentReturn, '*');
            delivered = true;
          }
        } catch {}
        if (delivered) window.close();
        window.setTimeout(() => {
          if (!window.closed) window.location.replace(fallbackUrl);
        }, 500);
      })();
    </script>
  </body>
</html>`);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method === 'GET') return handleFlutterwaveReturn(req, res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');
  if (!firebaseAdmin) return res.status(503).json({ status: 'failed', message: firebaseAdminConfigError });

  let userId = null;
  let packageId = null;
  let reference = null;
  let country = 'NG';
  let action;
  const legacySandbox = sandboxPayments() && !process.env.BACHS_API_KEY?.trim();

  try {
    const authResult = await authenticateRequestUser(req, firebaseAdmin);
    if (authResult.error) {
      return res.status(authResult.status).json({ status: 'failed', message: authResult.error });
    }

    const user = authResult.user;
    userId = user.id;
    action = req.body?.action;
    const markets = enabledPaymentMarkets({ bachs: !legacySandbox });
    if (action === 'markets') {
      return res.json({ markets: markets.map(({ country, name }) => ({ country, name })) });
    }
    const market = markets.find(({ country }) => country === (req.body?.country ?? 'NG'));
    if (!market) {
      return res.status(400).json({ status: 'failed', message: 'Payment is unavailable in this country' });
    }
    country = market.country;
    packageId = String(req.body?.packageId || '').trim();

    if (!packageId) {
      return res.status(400).json({ status: 'failed', message: 'A credit package is required' });
    }

    if (legacySandbox) {
      if (action !== 'quote') return res.json(await createSandboxPayment(user, packageId, resolveRequestOrigin(req)));
      const snapshot = await firebaseDb.collection('credit_packages').doc(packageId).get();
      const pkg = snapshot.data();
      if (!pkg?.is_active || pkg.status !== 'active') {
        return res.status(400).json({ status: 'failed', message: 'Credit package is no longer active' });
      }
      return res.json({
        country, amountNGN: Number(pkg.price_ngn), amount: Number(pkg.price_ngn), credits: Number(pkg.credits),
        currency: 'NGN', methods: ['Test card'], expiresAt: Date.now() + 5 * 60 * 1000,
      });
    }

    const [packageResult, profileResult] = await Promise.all([
      firebaseAdmin
        .from('credit_packages')
        .select('id, name, credits, price_ngn, is_active, status')
        .eq('id', packageId)
        .maybeSingle(),
      firebaseAdmin
        .from('users')
        .select('account_status')
        .eq('id', userId)
        .maybeSingle(),
    ]);

    if (packageResult.error) throw packageResult.error;
    if (!packageResult.data) {
      return res.status(404).json({ status: 'failed', message: 'Credit package not found' });
    }
    if (packageResult.data.is_active !== true || String(packageResult.data.status || '').toLowerCase() !== 'active') {
      return res.status(400).json({ status: 'failed', message: 'Credit package is no longer active' });
    }
    if (profileResult.error) throw profileResult.error;
    if (profileResult.data?.account_status === 'suspended') {
      return res.status(403).json({ status: 'failed', message: 'Account suspended' });
    }

    const credits = Number(packageResult.data.credits);
    const amountNGN = Number(packageResult.data.price_ngn);
    if (!Number.isSafeInteger(credits) || credits <= 0 || !Number.isFinite(amountNGN) || amountNGN <= 0) {
      return res.status(500).json({ status: 'failed', message: 'Credit package payment configuration is invalid' });
    }

    const checkout = { userId, packageId, amountNGN, credits };
    const signingKey = getBachsKey();
    if (action === 'quote') {
      const { userId: _quoteOwner, ...quote } = await createPaymentQuote(market, checkout, signingKey);
      return res.json(quote);
    }

    // Older clients still send only a package ID and use the standard NGN flow.
    const token = req.body?.quoteToken;
    const quote = token || country !== 'NG' ? readPaymentQuote(token, market, checkout, signingKey) : null;
    if ((token || country !== 'NG') && !quote) {
      return res.status(409).json({ status: 'failed', message: 'Your payment quote changed or expired. Refresh the quote and try again.' });
    }
    const amount = quote?.amount ?? amountNGN;
    const currency = market.currency;
    reference = `bachs_${crypto.randomUUID()}`;
    const redirectUrl = resolveFlutterwaveRedirectUrl(req);

    await logRequestEvent('initiate-flutterwave-payment.request', {
      userId,
      packageId,
      reference,
      credits,
      amountNGN,
      country, currency, amount,
    });
    if (!firebaseDb) {
      return res.status(503).json({ status: 'failed', message: 'Checkout storage is not configured' });
    }
    // Recover this user's older unconfirmed payments before starting a new one.
    if (process.env.FLUTTERWAVE_SECRET_KEY && !sandboxPayments()) {
      await settleUserPendingCheckouts(firebaseDb, userId, { secretKey: process.env.FLUTTERWAVE_SECRET_KEY });
    }
    const session = await createBachsSession({
      key: signingKey, reference, redirectUrl, email: user.email, amount, currency, market,
    });
    await createCheckoutRecord(firebaseDb, {
      ...checkout, packageName: packageResult.data.name || 'Credit package',
      reference, country, currency, amount, rate: quote?.rate ?? 1,
      gateway: 'bachs', providerCheckoutId: session.checkoutId,
    });

    return res.status(200).json(session);
  } catch (error) {
    const configurationError = error?.code === 'BACHS_CONFIGURATION_ERROR';
    await logErrorEvent(
      configurationError
        ? 'initiate-flutterwave-payment.configuration_error'
        : 'initiate-flutterwave-payment.exception',
      error,
      {
        userId,
        packageId,
        reference,
        country,
        providerStatus: Number(error?.providerStatus) || undefined,
      },
    );

    return res.status(configurationError ? 503 : 502).json({
      status: 'failed',
      message: configurationError
        ? 'Bachs checkout is temporarily unavailable'
        : action === 'quote' ? 'Could not get a payment quote. Try again shortly.' : 'Failed to initialize Bachs checkout',
    });
  }
}
