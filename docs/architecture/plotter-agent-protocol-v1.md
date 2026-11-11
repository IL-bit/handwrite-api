# Plotter agent protocol v1

Agent initiates HTTPS requests to `/agent/v1`. Device credentials are sent only as Bearer headers; enrollment and lease tokens are never query parameters. Unknown JSON fields are rejected, and backend time is authoritative for expiry.

`POST /enroll` consumes one short-lived token and returns a credential once. Authenticated endpoints provide heartbeat, preassigned claim, lease renew/release, typed events, manifest and artifact streaming. Artifact responses are `private, no-store` and never expose storage keys or arbitrary URLs.

The authenticated status endpoint is read-only and lease-scoped. Completion-receipt lookup accepts only the prior UUID idempotency key and returns data only when the terminal event is already durable; it cannot start or repeat execution.

Claim increments `leaseEpoch`; older epochs are rejected. `EXECUTION_START_REQUESTED` requires a live lease, matching manifest/profile/operation and short-lived backend `ARMED` state. It installs permanent `executionLockAt` and returns an operation-bound authorization. After that, expiry cannot release or reassign physical work. Every next artifact requires another local confirmation and backend arm.

Events use protocol version 1, monotonic sequence, UUID idempotency key and an exact payload schema. A gap requires reconciliation. Terminal acceptance returns a durable completion receipt; agent cache/journal cleanup is forbidden before the receipt is persisted. Breaking changes require `/agent/v2`.
