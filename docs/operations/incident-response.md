# Incident response

1. Protect people and hardware first: local emergency stop, pen up only when safe, power isolation if required.
2. Classify impact: security/credential, database, storage, Telegram, payment, compiler/archive, agent/GRBL or deployment.
3. Contain with the narrowest reversible action: disable the feature/worker, revoke a credential, disable webhook or stop assignments. Do not delete evidence.
4. Record UTC start, commit/deployment, safe public IDs, error codes, operator and actions. Never paste secrets, raw updates, documents, receipts, NC or personal locations.
5. Restore through the relevant runbook; verify readiness and invariant checks before re-enabling traffic.
6. For unknown payment state, do not confirm again. For unknown physical state, mark reconciliation required and never auto-resume.
7. Close only after root cause, affected data/jobs, recovery evidence, credential rotation if needed and follow-up owner decision are recorded.

Escalate immediately for suspected data exposure, duplicate payment/printing, corrupted immutable financial records, lost backups, unauthorized admin/device access or physical safety events. Rollback is in [rollback.md](../deployment/rollback.md).
