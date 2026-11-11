# ADR-013: GRBL agent transport and streaming

## Status

Stage 9A accepted; production adapter pending hardware spike.

## Decision

The engine uses send-response streaming: one bounded ASCII line is written, the next waits for `ok`, and file completion additionally requires `Idle`. `error`, `ALARM`, timeout or disconnect stops new writes and creates an uncertain/reconciliation outcome. Unknown firmware text is bounded diagnostic data, never success.

Only the deterministic simulator is enabled in stage 9A. Production mode rejects simulator and no Serial/TCP configuration is accepted. A real adapter will be selected only after transport, firmware, baud/framing, realtime commands, RX buffer, homing and reset behavior are measured. Character-counting remains rejected until RX capacity is confirmed.
