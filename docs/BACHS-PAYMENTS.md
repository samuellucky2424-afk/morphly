# Bachs payment cutover

Morphly uses Bachs hosted checkout for credit packages. The backend prices orders and credits wallets after a signed `collection.succeeded` event matches the stored checkout ID, currency, and amount.

## Sandbox

1. Configure `BACHS_API_KEY` with a sandbox key and `BACHS_WEBHOOK_SECRET` with the matching endpoint signing secret on an isolated Firebase-backed deployment. Register `POST /api/bachs-webhook` in the Bachs sandbox and subscribe to `collection.succeeded`.
2. Complete a test purchase, check the wallet and ledger, then replay the webhook and verify the credits were granted once. Close a checkout before payment and confirm no credits appear.

## Production

Deploy the desktop update before switching the shared backend to Bachs. Older desktop builds only open Flutterwave hosted payments. Use a live `BACHS_API_KEY` and the production endpoint's `BACHS_WEBHOOK_SECRET`. New payments settle into the main Bachs account.

Nigeria is enabled by default. To offer additional markets, set `BACHS_LOCAL_COUNTRIES` to the applicable comma-separated codes among `CM,KE,US`, set `EXCHANGE_RATE_API_KEY`, and verify the payment methods are enabled on the Bachs account. Bachs has no GBP checkout corridor in this integration.

Retain the Flutterwave verification credentials and webhook during the transition for previous purchases. The existing Firebase review checkout can still use Flutterwave when no Bachs key is configured in review mode.
