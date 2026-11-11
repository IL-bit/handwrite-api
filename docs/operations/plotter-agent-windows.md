# Plotter agent on Windows

## Stage 9A

1. Install the pinned Node.js 24/npm 11 dependencies and run `npm run agent:build`.
2. Create a dedicated data directory outside the repository and restrict its ACL to the operator account.
3. Keep the credential in Windows Credential Manager/DPAPI when that adapter is approved. The environment fallback is development-only; never pass a token in process arguments.
4. Set backend URL, device code, credential, data directory, timeouts, `GRBL_TRANSPORT=simulator` and `GRBL_STREAMING_MODE=send-response`.
5. Run in a foreground console. A process lock prevents duplicates. An active journal after restart always requires reconciliation and never resumes.

Confirm profile checksum, secured page, clear clamps, tool, origin/homing, pen-up state and physical emergency stop for every artifact. Never continue after timeout, disconnect, reset, alarm, lost position or corruption. Do not delete cache/journal before the durable terminal receipt.

During simulator streaming the foreground commands are `pause`, `resume`, `abort`, `reset` and `status`. Abort/reset ask for an explicit second confirmation. The same command contract will be mapped to hardware realtime bytes only after firmware acceptance.

Credential rotation creates a replacement and atomically revokes the previous token. Serial/TCP settings, service/Task Scheduler startup and unattended launch remain intentionally undocumented until stage 9B confirms the actual hardware transport.
