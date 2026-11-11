import type { GrblSendResponseStreamer } from '../grbl/streamer.js';

export type LocalSafetyState =
  'READY' | 'STREAMING' | 'PAUSED' | 'ABORTED' | 'RECONCILIATION_REQUIRED';

export class LocalSafetyController {
  private state: LocalSafetyState = 'READY';

  constructor(private readonly streamer: GrblSendResponseStreamer) {}

  markStreaming(): void {
    if (this.state !== 'READY') throw new Error('LOCAL_SAFETY_LOCKED');
    this.state = 'STREAMING';
  }

  markReady(): void {
    if (this.state === 'ABORTED' || this.state === 'RECONCILIATION_REQUIRED') {
      throw new Error('LOCAL_SAFETY_LOCKED');
    }
    this.state = 'READY';
  }

  async pause(): Promise<void> {
    if (this.state !== 'STREAMING') throw new Error('NOT_STREAMING');
    await this.streamer.pause();
    this.state = 'PAUSED';
  }

  async resume(): Promise<void> {
    if (this.state !== 'PAUSED') throw new Error('NOT_PAUSED');
    await this.streamer.resume();
    this.state = 'STREAMING';
  }

  async abort(confirmed: boolean): Promise<void> {
    if (!confirmed) throw new Error('ABORT_CONFIRMATION_REQUIRED');
    await this.streamer.emergencyReset();
    this.state = 'ABORTED';
  }

  async emergencyReset(confirmed: boolean): Promise<void> {
    if (!confirmed) throw new Error('RESET_CONFIRMATION_REQUIRED');
    await this.streamer.emergencyReset();
    this.state = 'RECONCILIATION_REQUIRED';
  }

  status(): LocalSafetyState {
    return this.state;
  }
}
