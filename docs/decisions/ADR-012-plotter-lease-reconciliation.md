# ADR-012: Plotter lease and reconciliation

## Status

Accepted for stage 9A.

## Decision

One preassigned device claims one run through a PostgreSQL lease. Claim increments a fencing epoch and returns a random token stored only as SHA-256. Events are unique by assignment/sequence and idempotency key.

The first valid start request installs `executionLockAt`. No expiry or release path can then make the physical run available for automatic retry. Disconnect, unknown controller state, sequence gap, reset or active-journal restart enters `RECONCILIATION_REQUIRED`; arbitrary-line resume is unsupported.

## Consequence

The protocol fences stale agents but does not promise exactly-once physical motion. Human inspection is mandatory whenever execution is uncertain, and the terminal journal remains until a durable backend receipt exists.
