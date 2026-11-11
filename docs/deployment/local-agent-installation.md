# Local plotter agent installation

Status: **simulator/staging only; production hardware installation is blocked**.

1. Install Node.js `24.15.0` and run `npm ci`, `npm run agent:test`, `npm run agent:build`.
2. Create a dedicated Windows user and a dedicated absolute data directory outside the repository; restrict its ACL to that user.
3. Copy `.env.agent.example` to an untracked local configuration and fill only the variables listed there.
4. Enroll the device, store the returned credential in Windows Credential Manager/DPAPI when that adapter exists, and verify the profile checksum out of band. Current ENV credential fallback is development-only.
5. Start in a foreground console. Verify heartbeat, assignment claim, checksum validation, pause/resume/abort/reset and restart reconciliation in simulator.
6. After any timeout, disconnect, alarm, reset, lost position or active journal, do not auto-resume. Reconcile from the backend and create an explicit reprint if required.

Do not configure Task Scheduler/service auto-start, serial/TCP, unattended launch or production `NODE_ENV`: Stage 9A rejects them. Hardware enablement requires stages 9B–9E and a completed [hardware acceptance report](../operations/hardware-acceptance-report.md).
