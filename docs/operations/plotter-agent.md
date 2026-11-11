# Plotter agent incidents

Stage 9A is simulator-only. Production hardware is blocked.

- Offline before execution: keep assignment leased/expired according to backend state, restore connectivity, then reclaim only through protocol rules.
- Offline, timeout or lost response after physical start: local stop, mark reconciliation required and never auto-resume.
- GRBL alarm/reset/lost position: emergency stop, inspect machine, discard automatic continuation and create an explicit reprint after review.
- Corrupt/active journal on restart: preserve it, compare assignment/lease epoch/sequence/checksums with backend and reconcile. Do not delete the journal to bypass safety.
- Credential compromise: disable gateway or revoke the device credential, rotate through enrollment, verify old credential rejection, then restore heartbeat.

Every run requires secured media, clear clamps, correct tool/origin, pen-up state, profile and NC checksums, physical emergency stop and an operator. See [hardware-acceptance-report.md](hardware-acceptance-report.md) and [production-runbook.md](production-runbook.md).
