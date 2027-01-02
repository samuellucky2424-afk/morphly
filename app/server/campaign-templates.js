import { COMMUNITY_CTA } from './campaign-copy.js';

const hello = '<p>Hi {{first_name}},</p>';
const team = '<p>— The Morphly Team</p>';
const dashboard = '<p><a href="{{dashboard_url}}">Open Morphly</a></p>';
const templates = [
  ['telegram-invitation', 'Telegram Community Invitation', 'Join the official Morphly community', '<p>Meet the Morphly team and other creators. Share ideas, ask questions, and tell us what would make your streams better.</p>', true],
  ['welcome-back', 'Welcome Back — Inactive Customers', 'We’d love to see you back on Morphly', '<p>It’s been a while. Open your dashboard whenever you’re ready to get back to streaming. If something got in the way, reply and tell us about it.</p>' + dashboard],
  ['feature', 'New Feature Announcement', 'Something new in Morphly', '<p>We’ve made an update to Morphly. Add the details here, including what changed and how customers can try it.</p>' + dashboard],
  ['feedback', 'Customer Feedback Request', 'Tell us how Morphly is working for you', '<p>What’s working well, and what should we improve? Reply with your feedback so our team can follow up.</p>'],
  ['streaming-resolution', 'Streaming Issue Resolution', 'An update on Morphly streaming', '<p>Add the affected feature, the resolution, and any steps customers should take to resume streaming.</p>' + dashboard],
  ['maintenance', 'Scheduled Maintenance Notice', 'Upcoming Morphly maintenance', '<p>Add the maintenance window, its time zone, and the features users may be unable to access.</p>'],
  ['low-credit', 'Low Credit Reminder', 'A reminder about your Morphly credits', '<p>Remaining credits: {{remaining_credits}}. Check your balance before starting your next stream.</p>' + dashboard],
  ['promotion', 'Promotional Campaign', 'An offer from Morphly', '<p>Add the offer, eligibility rules, and expiration date here.</p>' + dashboard],
];

const defaults = { status: 'draft', preview_text: '', sender_name: 'Morphly', reply_to: '', community_text: COMMUNITY_CTA, community_url: '' };

export const CAMPAIGN_TEMPLATES = [
  ...templates.map(([id, name, subject, text, community_cta = false]) => ({ ...defaults, id, name, subject, content: hello + text + team, community_cta })),
  { ...defaults, id: 'community-launch', name: 'Morphly Community Launch', subject: 'Help us build a better Morphly', community_cta: true,
    content: `${hello}<p>Thank you for being part of Morphly.</p><p>We've created an official Morphly community where you can connect with our team, report technical issues, request new features and share your honest feedback.</p><p>Whether you're currently using Morphly or haven't visited in a while, we'd love to hear from you.</p><p>Your feedback will help us improve streaming performance, reliability and your overall experience.</p><p><a href="{{telegram_link}}" data-cta="true">${COMMUNITY_CTA}</a></p><p>Thank you for helping us build a better Morphly.</p>${team}` },
];
