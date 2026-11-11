import { GrblSimulatorTransport } from '../src/grbl/simulator.js';
import { GrblSendResponseStreamer } from '../src/grbl/streamer.js';
import { LocalSafetyController } from '../src/safety/local-safety-controller.js';

describe('LocalSafetyController', () => {
  it('gives local pause/resume/reset priority without backend access', async () => {
    const transport = new GrblSimulatorTransport();
    const streamer = new GrblSendResponseStreamer(transport, 100);
    const safety = new LocalSafetyController(streamer);
    await transport.open();

    safety.markStreaming();
    await safety.pause();
    expect(safety.status()).toBe('PAUSED');
    await safety.resume();
    expect(safety.status()).toBe('STREAMING');
    await safety.emergencyReset(true);
    expect(safety.status()).toBe('RECONCILIATION_REQUIRED');
  });

  it('requires explicit confirmation for abort/reset', async () => {
    const transport = new GrblSimulatorTransport();
    const safety = new LocalSafetyController(
      new GrblSendResponseStreamer(transport, 100),
    );
    await transport.open();
    safety.markStreaming();

    await expect(safety.abort(false)).rejects.toThrow(
      'ABORT_CONFIRMATION_REQUIRED',
    );
  });
});
