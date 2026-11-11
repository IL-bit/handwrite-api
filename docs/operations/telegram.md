# Telegram operations

## Webhook setup

1. Keep `TELEGRAM_ENABLED=false` during migration/smoke prerequisites.
2. Generate a 32–256 character URL-safe webhook secret with a CSPRNG and store it only in Railway variables.
3. Set the HTTPS `/telegram/webhook` URL and the same value as Telegram `secret_token`; do not put the bot token in a URL, command history or logs.
4. Verify `getWebhookInfo`, `/start`, duplicate update handling, client rate limit and a denied admin action from a non-admin account.
5. Enable only one production transport; polling is rejected in production.

On webhook failures, disable it or the feature flag, preserve durable update state and inspect safe error codes. Rotation order: add the new backend secret, update Telegram webhook with the new secret, verify, then remove the old value. Bot-token rotation requires a maintenance window and full webhook re-registration.
