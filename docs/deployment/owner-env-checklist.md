# Owner ENV checklist

## Что нужно подготовить

1. Railway project/domain, PostgreSQL service and one backend replica.
2. BotFather token and numeric Telegram administrator ID.
3. Private S3-compatible bucket, region/endpoint and bucket-scoped credentials.
4. Bank display details; USDT remains disabled until a provider and settlement policy are implemented.
5. Approved DOCX/PDF limits and retention periods.
6. Approved pricing, payment, delivery and privacy decisions from `docs/development/open-questions.md`.
7. Measured GRBL settings, workspace, Z positions and safe feeds.
8. Confirmed hardware transport and COM port/baud; these are not accepted by Stage 9A yet.
9. Dedicated Windows user and data directory for the agent.

The owner generates the webhook secret with a CSPRNG before deployment; the backend only validates and reads it. The backend generates enrollment tokens, agent credentials, lease tokens, idempotency keys and public IDs. Never add their values to Git, documentation or chat. Safe placeholders are in `.env.example` and `.env.agent.example`; validation rules and ranges are in `src/config/env.validation.ts` and `apps/plotter-agent/src/config.ts`. Rotation procedures are in [secret-rotation.md](../security/secret-rotation.md).

Status means repository readiness, not that a Railway value already exists: `READY` has a validated implementation/default; `MISSING` needs an external value or owner decision; `NOT_USED` is intentionally disabled.

## Railway/backend

| Variable                                   | Required when              |   Secret | Created/obtained by                 | Status   |
| ------------------------------------------ | -------------------------- | -------: | ----------------------------------- | -------- |
| `NODE_ENV`                                 | always                     |       no | owner: `production`                 | READY    |
| `HOST`                                     | always                     |       no | owner: `0.0.0.0`                    | READY    |
| `PORT`                                     | always                     |       no | Railway                             | READY    |
| `DATABASE_URL`                             | always                     |      yes | Railway PostgreSQL reference        | MISSING  |
| `LOG_LEVEL`                                | always                     |       no | owner; normally `info`              | READY    |
| `TELEGRAM_ENABLED`                         | Telegram                   |       no | owner feature flag                  | READY    |
| `TELEGRAM_BOT_TOKEN`                       | Telegram                   |      yes | BotFather                           | MISSING  |
| `TELEGRAM_ADMIN_ID`                        | Telegram                   |       no | owner account                       | MISSING  |
| `TELEGRAM_TRANSPORT`                       | Telegram                   |       no | owner; production must be `webhook` | READY    |
| `TELEGRAM_WEBHOOK_URL`                     | webhook                    |       no | Railway public HTTPS domain + path  | MISSING  |
| `TELEGRAM_WEBHOOK_SECRET`                  | webhook                    |      yes | CSPRNG, 32–256 URL-safe characters  | MISSING  |
| `DOCUMENT_MAX_SIZE_BYTES`                  | always                     |       no | owner approves tested limit         | MISSING  |
| `DOCUMENT_MAX_ZIP_ENTRIES`                 | always                     |       no | owner approves tested limit         | MISSING  |
| `DOCUMENT_MAX_UNCOMPRESSED_BYTES`          | always                     |       no | owner approves tested limit         | MISSING  |
| `DOCUMENT_MAX_COMPRESSION_RATIO`           | always                     |       no | owner approves tested limit         | MISSING  |
| `STORAGE_PROVIDER`                         | always                     |       no | owner; production must be `s3`      | READY    |
| `STORAGE_BUCKET`                           | S3                         |       no | storage provider                    | MISSING  |
| `STORAGE_REGION`                           | S3                         |       no | storage provider                    | MISSING  |
| `STORAGE_ENDPOINT`                         | non-AWS S3                 |       no | storage provider                    | MISSING  |
| `STORAGE_ACCESS_KEY_ID`                    | static S3 credentials      |      yes | storage provider                    | MISSING  |
| `STORAGE_SECRET_ACCESS_KEY`                | static S3 credentials      |      yes | storage provider                    | MISSING  |
| `STORAGE_FORCE_PATH_STYLE`                 | path-style S3 (MinIO)      |       no | owner; `false` for Railway buckets  | OPTIONAL |
| `LIBREOFFICE_PATH`                         | document analysis          |       no | Railway runtime image               | MISSING  |
| `LIBREOFFICE_TIMEOUT_MS`                   | document analysis          |       no | owner after load test               | MISSING  |
| `PAYMENT_CARD_NUMBER`                      | bootstrap only (v1 card)   |      yes | owner; then ⚙️ Способы оплаты       | OPTIONAL |
| `PAYMENT_CARD_RECIPIENT`                   | bootstrap only (v1 card)   | personal | owner; then ⚙️ Способы оплаты       | OPTIONAL |
| `USDT_TRC20_WALLET`                        | bootstrap only (v1 USDT)   |   public | owner; then ⚙️ Способы оплаты       | OPTIONAL |
| `INVOICE_PAYMENT_WINDOW_SECONDS`           | invoices                   |       no | owner policy                        | MISSING  |
| `PAYMENT_RECEIPT_MAX_SIZE_BYTES`           | bank receipt               |       no | default `10000000`; `0` hides card  | DEFAULT  |
| `PAYMENT_RECEIPT_RETENTION_DAYS`           | bank receipt               |       no | default `180` days                  | DEFAULT  |
| `PAYMENT_SELF_REVIEW_POLICY`               | payment review             |       no | default `ALLOW_WITH_CONFIRMATION`   | DEFAULT  |
| `COMPILER_WORKER_ENABLED`                  | compiler                   |       no | owner feature flag                  | READY    |
| `COMPILER_WORKER_CONCURRENCY`              | compiler                   |       no | load-test result                    | MISSING  |
| `COMPILER_JOB_TIMEOUT_MS`                  | compiler                   |       no | load-test result                    | MISSING  |
| `COMPILER_MAX_PAGES`                       | compiler                   |       no | owner/load-test result              | MISSING  |
| `COMPILER_MAX_CHARACTERS`                  | compiler                   |       no | owner/load-test result              | MISSING  |
| `COMPILER_MAX_STROKES`                     | compiler                   |       no | owner/load-test result              | MISSING  |
| `COMPILER_MAX_POINTS`                      | compiler                   |       no | owner/load-test result              | MISSING  |
| `COMPILER_MAX_ARTIFACT_SIZE_BYTES`         | compiler                   |       no | owner/load-test result              | MISSING  |
| `COMPILER_TEMP_DIRECTORY`                  | custom temp root           |       no | Railway/runtime                     | READY    |
| `PRODUCTION_WORKER_ENABLED`                | production queue           |       no | owner feature flag                  | READY    |
| `PRODUCTION_WORKER_CONCURRENCY`            | production queue           |       no | fixed to `1`                        | READY    |
| `PRODUCTION_AUTO_NC_ENABLED`               | production NC              |       no | default `false`                     | READY    |
| `GCODE_MAX_LINES`                          | NC generation              |       no | accepted hardware/load limit        | MISSING  |
| `GCODE_MAX_FILE_SIZE_BYTES`                | NC generation              |       no | accepted hardware/load limit        | MISSING  |
| `GCODE_GENERATION_TIMEOUT_MS`              | NC generation              |       no | load-test result                    | MISSING  |
| `ARCHIVE_WORKER_ENABLED`                   | archive                    |       no | owner feature flag                  | READY    |
| `ARCHIVE_MAX_ENTRIES`                      | archive                    |       no | load-test result                    | MISSING  |
| `ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES`      | archive                    |       no | load-test result                    | MISSING  |
| `ARCHIVE_MAX_FILE_SIZE_BYTES`              | archive                    |       no | load-test result                    | MISSING  |
| `ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS`   | archive                    |       no | fixed approved implementation: `48` | READY    |
| `ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED`   | archive                    |       no | must remain `true`                  | READY    |
| `ARCHIVE_DOWNLOAD_TIMEOUT_MS`              | archive                    |       no | load-test result                    | MISSING  |
| `DELIVERY_TIMEZONE`                        | delivery                   |       no | owner                               | READY    |
| `DELIVERY_PROPOSAL_TTL_HOURS`              | production delivery        |       no | owner decision                      | MISSING  |
| `DELIVERY_REMINDER_BEFORE_MINUTES`         | production delivery        |       no | owner decision                      | MISSING  |
| `DELIVERY_COMPLETION_POLICY`               | production delivery        |       no | owner decision                      | MISSING  |
| `PLOTTER_GATEWAY_ENABLED`                  | agent gateway              |       no | owner feature flag                  | NOT_USED |
| `PLOTTER_GATEWAY_PUBLIC_URL`               | enabled production gateway |       no | Railway HTTPS domain                | MISSING  |
| `PLOTTER_AGENT_PROTOCOL_VERSION`           | gateway                    |       no | code; only `1`                      | READY    |
| `PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS` | gateway                    |       no | accepted operations value           | READY    |
| `PLOTTER_AGENT_OFFLINE_AFTER_SECONDS`      | gateway                    |       no | accepted operations value           | READY    |
| `PLOTTER_ASSIGNMENT_LEASE_SECONDS`         | gateway                    |       no | accepted operations value           | READY    |
| `PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS`  | gateway                    |       no | accepted operations value           | READY    |
| `PLOTTER_RUN_ARM_TTL_SECONDS`              | gateway                    |       no | accepted safety value               | READY    |
| `PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES`       | gateway                    |       no | protocol limit                      | READY    |
| `PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS`   | gateway                    |       no | accepted security value             | READY    |
| `PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS`     | enrollment                 |       no | accepted security value             | READY    |

Static S3 keys are optional when the provider credential chain is available, but the pair must never be partially configured. Hardware profile values are versioned in the database and are deliberately absent from Railway ENV.

## Local agent

| Variable                           | Required when |        Secret | Created/obtained by                            | Status  |
| ---------------------------------- | ------------- | ------------: | ---------------------------------------------- | ------- |
| `NODE_ENV`                         | always        |            no | operator; Stage 9A accepts non-production only | READY   |
| `PLOTTER_AGENT_BACKEND_URL`        | always        |            no | Railway HTTPS domain                           | MISSING |
| `PLOTTER_AGENT_DEVICE_CODE`        | always        |            no | backend enrollment                             | MISSING |
| `PLOTTER_AGENT_CREDENTIAL`         | always        |           yes | backend enrollment; store OS-protected         | MISSING |
| `PLOTTER_AGENT_PROFILE_CHECKSUM`   | always        |            no | verified backend profile                       | MISSING |
| `PLOTTER_AGENT_DATA_DIRECTORY`     | always        | personal path | operator                                       | MISSING |
| `PLOTTER_AGENT_POLL_INTERVAL_MS`   | always        |            no | tested default                                 | READY   |
| `PLOTTER_AGENT_REQUEST_TIMEOUT_MS` | always        |            no | tested default                                 | READY   |
| `GRBL_TRANSPORT`                   | Stage 9A      |            no | only `simulator` accepted                      | READY   |
| `GRBL_ACK_TIMEOUT_MS`              | simulator     |            no | tested default                                 | READY   |
| `GRBL_STREAMING_MODE`              | always        |            no | only `send-response` accepted                  | READY   |

Serial/TCP variables are not listed because no hardware adapter reads them. Production agent installation is therefore blocked, not silently configured with guessed port/baud values.

## Payment details

`PAYMENT_CARD_NUMBER`, `PAYMENT_CARD_RECIPIENT` and `USDT_TRC20_WALLET` are **only for the first initialization**. On a database without `payment_method_configs` rows they become version 1 (`PAYMENT_METHOD_CONFIG_BOOTSTRAPPED` audit). After that, the card, the TRC20 wallet, enable/disable and the daily USDT rate are managed in the bot under `⚙️ Способы оплаты`; changing these env values has no effect and only logs `PAYMENT_METHOD_CONFIG_ENV_IGNORED` (without values). Invalid values still fail the startup validation.

`PAYMENT_RECEIPT_MAX_SIZE_BYTES` (default `10000000`) and `PAYMENT_RECEIPT_RETENTION_DAYS` (default `180`) control bank receipts. **Without both values a bank card enabled in the bot is hidden from clients**: the admin overview shows `💳 Банковская карта — ⚠️ включена, но клиенты её НЕ видят` with the variable names, and startup logs `BANK_CARD_HIDDEN_RECEIPTS_NOT_CONFIGURED` (names only). An explicit `PAYMENT_RECEIPT_MAX_SIZE_BYTES=0` still disables receipt uploads and therefore the card. After changing them, restart the bot.

`PAYMENT_SELF_REVIEW_POLICY` decides whether the admin may confirm or reject a payment for an order placed from their own Telegram account (owner test orders). With a single admin (`TELEGRAM_ADMIN_ID`) keep the default `ALLOW_WITH_CONFIRMATION`: the bot asks for one extra confirmation and the audit event is marked `selfReview: true`. Set `FORBID` only when a second reviewer exists — otherwise such payments can never be reviewed.
