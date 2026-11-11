# Secret rotation

Never print old/new values, pass them in query strings or store them in files/history. Verify the replacement before revoking the old credential; if overlap is unsupported, schedule downtime and keep the feature disabled during rotation.

| Secret                   | Rotation sequence                                                               | Verification/rollback                                                                     |
| ------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Telegram bot token       | disable bot; revoke/create via BotFather; update Railway; re-register webhook   | `/start`, webhook info, old token rejected; disable on failure                            |
| webhook secret           | update Railway and Telegram `secret_token` in a coordinated window              | valid request accepted, old secret rejected; disable webhook on ambiguity                 |
| PostgreSQL credential    | create/rotate provider credential; update reference; restart                    | readiness + migration table + read/write smoke; restore previous reference if still valid |
| S3 keys                  | create scoped replacement; update both variables; smoke read/write/delete       | readiness + reconciliation; revoke new and restore old pair if needed                     |
| exchange provider key    | feature currently absent                                                        | keep USDT disabled                                                                        |
| agent credential         | issue replacement through backend rotation, persist atomically, then revoke old | heartbeat/claim with new, old rejected; gateway disabled on failure                       |
| observability header/DSN | provider-specific; integration absent                                           | no variables until implemented                                                            |

Enrollment tokens are short-lived and single-use; lease/idempotency/public IDs are not manually rotated. Suspected exposure is an incident: revoke first, contain access, rotate, scan logs/history/artifacts and document impact.
