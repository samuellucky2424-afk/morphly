import { escapeHtml, SOFTWARE_URL } from './customer-engagement.js';

// The hosted Lambda loader cannot require the sanitizer's ESM-only parser.
const { default: sanitizeHtml } = await (process.env.VERCEL === '1'
  ? import('./campaign-sanitizer.generated.cjs')
  : import('sanitize-html'));

export const COMMUNITY_CTA = 'Join the Morphly Community';
export const CAMPAIGN_VARIABLES = ['first_name', 'username', 'remaining_credits', 'telegram_link', 'dashboard_url', 'unsubscribe_url'];
const urlVariables = new Set(['telegram_link', 'dashboard_url', 'unsubscribe_url']);
const placeholder = /\{\{\s*([a-z_]+)\s*\}\}/g;

export class CampaignError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function campaignText(value, limit, label, required = false) {
  const text = typeof value === 'string' ? value.trim() : '';
  if ((required && !text) || text.length > limit || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new CampaignError(`Enter a valid ${label} (${limit} characters maximum).`);
  }
  return text;
}

export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email)
    && !email.split('@')[0].split('.').some(part => !part) ? email : '';
}

function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url.href : '';
  } catch { return ''; }
}

export function telegramUrl(value) {
  if (!value) return '';
  const validated = httpsUrl(value);
  if (!validated || !/^https:\/\/t\.me\/(?:\+[\w-]+|joinchat\/[\w-]+|[a-zA-Z][\w]{3,31})\/?$/.test(validated)) {
    throw new CampaignError('Enter an HTTPS t.me invitation or official community URL.');
  }
  return validated.replace(/\/$/, '');
}

function safeLink(value) {
  const token = value?.match(/^\{\{\s*([a-z_]+)\s*\}\}$/);
  return token && urlVariables.has(token[1]) ? `{{${token[1]}}}` : httpsUrl(value);
}

export function sanitizeCampaignHtml(value) {
  if (typeof value !== 'string' || value.length > 32000) throw new CampaignError('Email content is too long.');
  return sanitizeHtml(value, {
    allowedTags: ['h1', 'h2', 'h3', 'p', 'div', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li', 'a', 'img', 'br', 'hr', 'blockquote'],
    allowedAttributes: { a: ['href', 'data-cta'], img: ['src', 'alt'] },
    allowedSchemes: ['https'], allowProtocolRelative: false,
    transformTags: {
      a: (_tag, attrs) => ({ tagName: 'a', attribs: { href: safeLink(attrs.href), ...(attrs['data-cta'] === 'true' ? { 'data-cta': 'true' } : {}) } }),
      img: (_tag, attrs) => ({ tagName: 'img', attribs: { src: httpsUrl(attrs.src), alt: String(attrs.alt || '').slice(0, 160) } }),
    },
    exclusiveFilter: frame => frame.tag === 'img' && !frame.attribs.src,
  });
}

export function validateCampaignCopy(input, { template = false, ready = false } = {}) {
  const name = campaignText(input?.name, 100, 'internal name', true);
  const subject = campaignText(input?.subject, 160, 'subject', ready || template);
  const preview_text = campaignText(input?.preview_text, 160, 'preview text');
  const sender_name = campaignText(input?.sender_name, 65, 'sender name') || 'Morphly';
  if (/[<>"\\]/.test(sender_name)) throw new CampaignError('Use a plain sender display name.');
  const reply_to = normalizeEmail(input?.reply_to);
  if (input?.reply_to && !reply_to) throw new CampaignError('Enter a valid reply-to email address.');
  const content = sanitizeCampaignHtml(input?.content ?? '');
  for (const text of [subject, preview_text, content]) {
    if ([...text.matchAll(/\{\{([^{}]*)\}\}/g)].some(([, name]) => !CAMPAIGN_VARIABLES.includes(name.trim()))) {
      throw new CampaignError('Email contains an unsupported personalization variable.');
    }
  }
  if ((ready || template) && !sanitizeHtml(content, { allowedTags: ['img'], allowedAttributes: {} }).trim()) {
    throw new CampaignError('Add email content first.');
  }
  return { name, subject, preview_text, sender_name, reply_to, content, community_cta: input?.community_cta === true,
    community_text: campaignText(input?.community_text, 65, 'community button text') || COMMUNITY_CTA,
    community_url: telegramUrl(input?.community_url) };
}

const substitute = (value, variables, escape = String) => value.replace(placeholder, (_, key) => escape(variables[key] ?? ''));

export function renderCampaignEmail(campaign, { email, firstName, username, credits, from, telegram, unsubscribeUrl, preview = false }) {
  const community = telegramUrl(campaign.community_url || telegram);
  const variables = {
    first_name: firstName || 'there', username: username || 'Morphly customer',
    remaining_credits: credits != null && Number.isFinite(Number(credits)) ? String(Number(credits)) : 'See your dashboard',
    telegram_link: community, dashboard_url: `${SOFTWARE_URL}/#/dashboard`, unsubscribe_url: unsubscribeUrl,
  };
  // A missing optional link becomes text instead of a broken or relative URL.
  const inlineCommunity = /<a href="\{\{telegram_link\}\}" data-cta="true">[^<]*<\/a>/g;
  const hasInlineCommunity = Boolean(campaign.content.match(inlineCommunity));
  const withCommunity = campaign.content.replace(inlineCommunity, () => campaign.community_cta && community
    ? `<a href="{{telegram_link}}" data-cta="true">${escapeHtml(campaign.community_text)}</a>` : '');
  const source = withCommunity.replace(/href="\{\{([a-z_]+)\}\}"/g, (_, key) => variables[key] ? `href="${escapeHtml(variables[key])}"` : '');
  const content = substitute(source, variables, escapeHtml)
    .replace(/<a([^>]*) data-cta="true"([^>]*)>/g, '<a$1$2 style="display:inline-block;padding:12px 20px;background:#b91c35;border-radius:6px;color:white;text-decoration:none;font-weight:bold">')
    .replace(/<img /g, '<img style="display:block;max-width:100%;height:auto" ');
  const cta = campaign.community_cta && community && !hasInlineCommunity ? `<p style="margin:24px 0"><a href="${escapeHtml(community)}" style="display:inline-block;padding:12px 20px;background:#b91c35;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold">${escapeHtml(campaign.community_text)}</a></p>` : '';
  const subject = substitute(campaign.subject, variables).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
  const preheader = `<div style="display:none;max-height:0;overflow:hidden">${substitute(campaign.preview_text, variables, escapeHtml)}</div>`;
  const footer = `<p style="margin:28px 0 0;padding-top:16px;border-top:1px solid #e6e1dc;font-size:13px;color:#59514e">Morphly · <a href="${SOFTWARE_URL}">live.morphly.fun</a><br><a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe from marketing emails</a></p>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head><body style="margin:0;background:#f7f5f1;color:#242122;font:16px/1.6 Arial,sans-serif">${preheader}<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:20px 12px"><table role="presentation" width="100%" style="max-width:600px;background:white;border:1px solid #e6e1dc;text-align:left"><tr><td style="padding:24px"><a href="${SOFTWARE_URL}" style="font-weight:bold;font-size:22px;color:#b91c35;text-decoration:none">Morphly</a><div style="margin-top:22px;overflow-wrap:anywhere">${content}</div>${cta}${footer}</td></tr></table></td></tr></table></body></html>`;
  if (preview) return { subject, html };
  const textSource = `${content}${cta}`.replace(/<a\b[^>]*\bhref="([^"\n]+)"[^>]*>([\s\S]*?)<\/a>/g, (_match, url, label) => `${label} (${url})`)
    .replace(/<\/(?:p|div|h[1-3]|blockquote|li)>|<br\s*\/?>/gi, '\n').replace(/<li>/gi, '• ');
  const text = sanitizeHtml(textSource, { allowedTags: [], allowedAttributes: {} })
    .replace(/&(?:amp|lt|gt|quot|#39);/g, token => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[token]).trim();
  return { from: `${campaign.sender_name} <${from}>`, to: [email], subject, html,
    text: `${text}\n\nUnsubscribe from marketing emails: ${unsubscribeUrl}`,
    ...(campaign.reply_to ? { reply_to: campaign.reply_to } : {}),
    headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } };
}

export function campaignSender(config) {
  const value = String(config.RESEND_FROM_EMAIL || '').trim();
  return normalizeEmail(value.match(/<([^<>]+)>$/)?.[1] || value);
}
