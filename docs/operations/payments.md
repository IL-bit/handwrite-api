# Payment operations

Payments remain disabled until owner policy, details, retention and PostgreSQL concurrency evidence exist.

- Review only server-stored invoice/payment snapshots and bounded validated PDF receipts.
- A timely `UNDER_REVIEW` attempt pauses expiry under the current safe policy; the owner must formally approve it.
- Confirmation/rejection is server-side, authorized and idempotent. Never edit totals, expiry, evidence or `PAID` rows directly.
- Simultaneous confirmation/expiry and two confirmations must be tested on PostgreSQL before enablement.
- Refund is not implemented. Record an external refund through an approved future workflow; do not mutate history.
- USDT issuance is disabled: no production rate provider, rounding, evidence/TXID uniqueness or under/overpayment policy exists.

For a stuck review, identify invoice and attempt by safe public ID, verify expiry/evidence once, perform one admin action and confirm the audit/outbox result. If outcome is unknown, stop and reconcile; do not repeat confirmation.
