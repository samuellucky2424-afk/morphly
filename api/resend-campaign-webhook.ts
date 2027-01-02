import { createCampaignWebhookHandler } from '../app/server/api/email-campaigns.js';

export const config = { api: { bodyParser: false } };
export default createCampaignWebhookHandler();
