import { GrblProtocolParser, type GrblEvent } from './protocol.js';
import type { GrblTransportPort } from './transport.js';

export interface StreamProgress {
  acknowledgedLines: number;
  totalLines: number;
}

export class GrblSendResponseStreamer {
  private readonly parser = new GrblProtocolParser();
  private readonly events: GrblEvent[] = [];
  private waiter: (() => void) | null = null;
  private disconnected = false;
  private paused = false;
  private cancelled = false;
  private resumeWaiter: (() => void) | null = null;

  constructor(
    private readonly transport: GrblTransportPort,
    private readonly acknowledgementTimeoutMs: number,
  ) {
    this.transport.onData((bytes) => {
      this.events.push(...this.parser.feed(bytes));
      this.waiter?.();
    });
    this.transport.onDisconnect(() => {
      this.disconnected = true;
      this.waiter?.();
    });
  }

  async stream(
    body: Buffer,
    onProgress: (progress: StreamProgress) => Promise<void> | void,
  ): Promise<void> {
    const lines = this.lines(body);
    for (let index = 0; index < lines.length; index += 1) {
      await this.waitWhilePaused();
      if (this.cancelled) throw new Error('GRBL_STREAM_ABORTED');
      await this.transport.write(Buffer.from(`${lines[index]}\n`, 'ascii'));
      const acknowledgement = await this.nextEvent((event) =>
        ['ok', 'error', 'alarm'].includes(event.type),
      );
      if (acknowledgement.type === 'error') {
        throw new Error(`GRBL_ERROR_${acknowledgement.code}`);
      }
      if (acknowledgement.type === 'alarm') {
        throw new Error(`GRBL_ALARM_${acknowledgement.code}`);
      }
      await onProgress({
        acknowledgedLines: index + 1,
        totalLines: lines.length,
      });
    }
    await this.transport.write(Uint8Array.of(0x3f));
    const status = await this.nextEvent((event) => event.type === 'status');
    if (status.type !== 'status' || status.state !== 'Idle') {
      throw new Error('GRBL_FINAL_STATE_NOT_IDLE');
    }
  }

  async handshake(): Promise<void> {
    await this.transport.write(Uint8Array.of(0x3f));
    const status = await this.nextEvent((event) => event.type === 'status');
    if (status.type !== 'status' || status.state !== 'Idle') {
      throw new Error(`GRBL_HANDSHAKE_STATE_${status.type}`);
    }
  }

  async pause(): Promise<void> {
    await this.transport.write(Uint8Array.of(0x21));
    this.paused = true;
  }

  async resume(): Promise<void> {
    await this.transport.write(Uint8Array.of(0x7e));
    this.paused = false;
    this.resumeWaiter?.();
    this.resumeWaiter = null;
  }

  async emergencyReset(): Promise<void> {
    this.cancelled = true;
    this.paused = false;
    this.resumeWaiter?.();
    this.resumeWaiter = null;
    await this.transport.write(Uint8Array.of(0x18));
  }

  private lines(body: Buffer): string[] {
    const text = body.toString('ascii');
    if (!body.equals(Buffer.from(text, 'ascii')) || !text.endsWith('\n')) {
      throw new Error('INVALID_GCODE_ENCODING');
    }
    const lines = text.slice(0, -1).split('\n');
    if (lines.some((line) => line.length === 0 || line.length > 160)) {
      throw new Error('INVALID_GCODE_LINE');
    }
    return lines;
  }

  private async nextEvent(
    predicate: (event: GrblEvent) => boolean,
  ): Promise<GrblEvent> {
    const deadline = Date.now() + this.acknowledgementTimeoutMs;
    while (true) {
      if (this.disconnected) throw new Error('GRBL_STATE_UNCERTAIN');
      const index = this.events.findIndex(predicate);
      if (index >= 0) return this.events.splice(index, 1)[0]!;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('GRBL_ACK_TIMEOUT_STATE_UNCERTAIN');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiter = () => {
          clearTimeout(timer);
          this.waiter = null;
          resolve();
        };
      });
    }
  }

  private async waitWhilePaused(): Promise<void> {
    while (this.paused && !this.cancelled) {
      await new Promise<void>((resolve) => {
        this.resumeWaiter = resolve;
      });
    }
  }
}
