# Morphly email campaigns

The existing admin site serves `/admin/email-campaigns`. The campaign API checks the authenticated Firebase account, token revocation, current active admin membership, and verified email before reading campaign or recipient data. The campaign worker uses a separate cron credential. Direct client Firestore access stays denied by the existing rules. Essential payment and account email continues through the current engagement flow.

## Firestore changes

This implementation adds collections without changing existing customer, wallet, payment, session, or authentication records. There is no SQL migration.

| Collection | Purpose |
| --- | --- |
| `email_campaigns` | Drafts, schedule, immutable reviewed copy, audience, creator, timestamps, and delivery totals |
| `email_campaigns/{id}/email_campaign_recipients` | Individual dispatch state, attempts, event timestamps, and provider message ID keyed by normalized email hash |
| `email_campaigns/{id}/audience_snapshots` | Temporary chunks of administrator-confirmed IDs and address hashes, deleted as recipients are prepared or when a schedule is cancelled |
| `email_templates` | Reusable copy, editable templates, and the unsent Morphly Community Launch template |
| `email_events` | Deduplicated signed provider events, normalized links, and a 90-day retention timestamp |
| `email_campaign_provider_messages` | Provider message lookup and pending event reconciliation |
| `email_suppressions` | Provider suppressions and marketing opt-outs keyed by canonical address hash |
| `email_campaign_settings`, `email_campaign_limits`, `email_campaign_rate_limits`, `email_campaign_test_requests` | Configuration, leases, budgets, throttles and idempotent test receipts |

Campaign unsubscribe writes to the existing `customer_email_preferences` and records an address-level opt-out, so legacy optional reminders respect the same account preference. The existing `admin_audit_logs` stores campaign and template mutations and test-send requests. No recipient lists, email markup, sender keys, or unsubscribe signatures are copied into audit entries.

After review, apply `firestore.indexes.json` to the intended Firebase database before using status filters. It defines the status and creation-time index, excludes large payloads from indexing, and configures TTL for webhook records. Apply these additions alongside any existing out-of-repository indexes and field policies. A Terraform or Firebase CLI index deployment can suggest deleting live indexes absent from this file. Do not accept such a deletion. The backend creates collections on first use and lazily seeds nine editable templates, including the unsent community-launch copy.

## Deployment configuration

| Configuration | Value |
| --- | --- |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Reuse the existing server-only sending key and verified sender address |
| `CRON_SECRET` | Reuse the secret Vercel sends to `/api/email-campaign-worker` |
| `RESEND_CAMPAIGN_WEBHOOK_SECRET` | Signing secret for `/api/resend-campaign-webhook` on the intended environment |
| `EMAIL_CAMPAIGNS_UNSUBSCRIBE_SECRET` | Separate high-entropy server secret of 32 or more characters. Keep it stable so sent opt-out links remain valid |
| `EMAIL_CAMPAIGNS_MODE` | `disabled` initially, `test` for restricted test sends, or `live` after approval. Bulk delivery requires Vercel's production environment |
| `EMAIL_CAMPAIGNS_TEST_RECIPIENTS` | Comma-separated QA addresses. Required for `test` mode. If set in production, it also limits test sends |
| `EMAIL_CAMPAIGNS_DAILY_LIMIT`, `EMAIL_CAMPAIGNS_MONTHLY_LIMIT` | Campaign attempt budgets in UTC. Defaults 60 and 1,500. Set them below the allowance remaining after transactional mail |
| `EMAIL_CAMPAIGNS_REQUESTS_PER_SECOND` | Defaults to 1. Resend rate limits are team-wide and the existing transactional sender shares the allowance |
| `EMAIL_CAMPAIGNS_OPEN_TRACKING`, `EMAIL_CAMPAIGNS_CLICK_TRACKING` | Set to `true` only after enabling the corresponding tracking in Resend. Leave them off otherwise |
| `EMAIL_PUBLIC_BASE_URL` | Existing public site origin for unsubscribe links |

Subscribe the new Resend webhook to `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.failed`, `email.suppressed`, `email.complained`, `email.opened`, `email.clicked`, `suppression.added`, and `suppression.removed`. Update the official Telegram invitation in Campaign Settings before sending a template with its community CTA enabled. Settings also supports importing existing Resend suppressions using the configured key when it has permission to list them. If the key cannot list suppressions, resolve that before relying on the local counts as a complete view of the provider's historical suppression list. Resend still enforces its own suppressions. [Webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests) · [List suppressions](https://resend.com/docs/api-reference/suppressions/list-suppressions)

The worker uses a one-minute Vercel cron on Morphly’s existing Pro team. A Send Now response commits the queue before starting a bounded background batch. Work beyond the batch, future campaigns, and retries are picked up by subsequent runs. A campaign is eligible at its scheduled instant and begins on the next available worker run, subject to quotas. Expired leases can be recovered. A message with an uncertain provider response is retried with the original payload and key inside the provider’s 24-hour idempotency window. After 23 hours the worker marks it for review instead of trying a potentially duplicate send. Campaign completion reflects finished dispatch. Delivered totals increase only after provider delivery events. [Vercel Cron](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs) · [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys) · [Resend sending limits](https://resend.com/docs/api-reference/rate-limit)

## Audience and reporting limits

Active means a recent Firebase sign-in or recorded stream output. Inactivity uses the last such activity and a registration-date baseline for accounts with no later activity. Older sessions with incomplete tracking are visible only when there is retained usage evidence. A purchase is a successful credit-purchase transaction, including one later refunded. Credit filters use the wallet’s recorded current credits and exclude accounts with no recorded balance. Additional registration date filters use inclusive UTC calendar dates. Verified addresses are normalized and deduplicated, and the worker checks current account status, address identity, preferences, and suppressions immediately before sending. The reviewed snapshot never adds accounts after confirmation.

There is a limit of 10,000 recipients per confirmed campaign and 100,000 rows per scanned source. Larger audiences fail explicitly. The admin overview does not extrapolate beyond the records it reads. Click and open counts are unique recipients, rates use reported deliveries, and Telegram metrics are link clicks. Open counts depend on mailbox behavior. A historic lack of opt-in evidence must be assessed against Morphly’s audience policy before enabling bulk sends. Existing marketing opt-outs are honored.

## Local verification

Run `npm test` in `app`. Campaign tests inject a restricted set of local Firebase account/Firestore fixtures and stub the existing Resend HTTP endpoint. They never send messages. A hosted test can use `test` mode with approved QA addresses, a preview-specific Firebase database, and its own webhook secret. Review the deployment and approval separately before any production enablement.
