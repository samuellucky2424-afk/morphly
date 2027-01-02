import type { IncomingMessage, ServerResponse } from 'node:http';

type CampaignRoute = (request: IncomingMessage, response: ServerResponse) => Promise<unknown>;
export function createCampaignWebhookHandler(): CampaignRoute;
export function createCampaignWorkerHandler(): CampaignRoute;
