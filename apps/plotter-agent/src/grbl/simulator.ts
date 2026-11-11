import type { GrblIdentity, GrblTransportPort } from './transport.js';

export interface SimulatorOptions {
  acknowledgementDelayMs?: number;
  fragmentResponses?: boolean;
  errorAtLine?: number;
  alarmAtLine?: number;
  disconnectAtLine?: number;
  loseResponseAtLine?: number;
}

export class GrblSimulatorTransport implements GrblTransportPort {
  private readonly dataCallbacks = new Set<(bytes: Uint8Array) => void>();
  private readonly disconnectCallbacks = new Set<() => void>();
  private openState = false;
  private lineNumber = 0;
  private state = 'Idle';

  constructor(private readonly options: SimulatorOptions = {}) {}

  open(): Promise<void> {
    this.openState = true;
    this.emit('Grbl 1.1h [simulator]\r\n');
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.openState = false;
    return Promise.resolve();
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (!this.openState) throw new Error('SIMULATOR_DISCONNECTED');
    if (bytes.length === 1 && bytes[0] === 0x3f) {
      this.emit(`<${this.state}|MPos:0.000,0.000,0.000>\r\n`);
      return;
    }
    if (bytes.length === 1 && bytes[0] === 0x21) {
      this.state = 'Hold';
      this.emit('<Hold|MPos:0.000,0.000,0.000>\r\n');
      return;
    }
    if (bytes.length === 1 && bytes[0] === 0x7e) {
      this.state = 'Run';
      this.emit('<Run|MPos:0.000,0.000,0.000>\r\n');
      return;
    }
    if (bytes.length === 1 && bytes[0] === 0x18) {
      this.state = 'Alarm';
      this.emit('Grbl 1.1h [reset]\r\n');
      return;
    }
    const line = Buffer.from(bytes).toString('ascii');
    if (!line.endsWith('\n') || line.length > 161) {
      this.emit('error:2\r\n');
      return;
    }
    this.lineNumber += 1;
    this.state = 'Run';
    if (this.options.disconnectAtLine === this.lineNumber) {
      this.openState = false;
      for (const callback of this.disconnectCallbacks) callback();
      return;
    }
    if (this.options.loseResponseAtLine === this.lineNumber) return;
    const response =
      this.options.alarmAtLine === this.lineNumber
        ? 'ALARM:1\r\n'
        : this.options.errorAtLine === this.lineNumber
          ? 'error:2\r\n'
          : 'ok\r\n';
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        this.emit(response);
        if (response.startsWith('ok')) this.state = 'Idle';
        resolve();
      }, this.options.acknowledgementDelayMs ?? 0);
    });
  }

  onData(callback: (bytes: Uint8Array) => void): () => void {
    this.dataCallbacks.add(callback);
    return () => this.dataCallbacks.delete(callback);
  }

  onDisconnect(callback: () => void): () => void {
    this.disconnectCallbacks.add(callback);
    return () => this.disconnectCallbacks.delete(callback);
  }

  getIdentity(): Promise<GrblIdentity> {
    return Promise.resolve({
      transport: 'simulator',
      firmware: 'Grbl 1.1h simulator',
    });
  }

  private emit(value: string): void {
    const buffer = Buffer.from(value, 'ascii');
    if (this.options.fragmentResponses && buffer.length > 1) {
      const middle = Math.floor(buffer.length / 2);
      for (const callback of this.dataCallbacks) {
        callback(buffer.subarray(0, middle));
        callback(buffer.subarray(middle));
      }
      return;
    }
    for (const callback of this.dataCallbacks) callback(buffer);
  }
}
