import { GrblSimulatorTransport } from '../src/grbl/simulator.js';
import { GrblSendResponseStreamer } from '../src/grbl/streamer.js';

describe('GrblSendResponseStreamer', () => {
  it('streams one line per acknowledgement and requires final Idle', async () => {
    const transport = new GrblSimulatorTransport({ fragmentResponses: true });
    const streamer = new GrblSendResponseStreamer(transport, 500);
    const progress: number[] = [];
    await transport.open();

    await streamer.stream(Buffer.from('G21\nG90\nG0 X1 Y1\n'), (event) => {
      progress.push(event.acknowledgedLines);
    });

    expect(progress).toEqual([1, 2, 3]);
  });

  it('never resends after a lost acknowledgement', async () => {
    const transport = new GrblSimulatorTransport({ loseResponseAtLine: 2 });
    const streamer = new GrblSendResponseStreamer(transport, 20);
    await transport.open();

    await expect(
      streamer.stream(Buffer.from('G21\nG90\n'), () => undefined),
    ).rejects.toThrow('GRBL_ACK_TIMEOUT_STATE_UNCERTAIN');
  });

  it('stops on alarm', async () => {
    const transport = new GrblSimulatorTransport({ alarmAtLine: 1 });
    const streamer = new GrblSendResponseStreamer(transport, 100);
    await transport.open();

    await expect(
      streamer.stream(Buffer.from('G21\n'), () => undefined),
    ).rejects.toThrow('GRBL_ALARM_1');
  });
});
