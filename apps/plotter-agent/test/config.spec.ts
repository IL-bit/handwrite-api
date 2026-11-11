import { readAgentConfig } from '../src/config.js';

const valid = {
  NODE_ENV: 'development',
  PLOTTER_AGENT_BACKEND_URL: 'https://backend.example.com',
  PLOTTER_AGENT_DEVICE_CODE: 'plotter-1',
  PLOTTER_AGENT_CREDENTIAL: `agt_${'a'.repeat(43)}`,
  PLOTTER_AGENT_PROFILE_CHECKSUM: 'b'.repeat(64),
  PLOTTER_AGENT_DATA_DIRECTORY: 'D:\\PlotterAgentData',
  GRBL_TRANSPORT: 'simulator',
  GRBL_STREAMING_MODE: 'send-response',
};

describe('readAgentConfig', () => {
  it('accepts only the stage 9A simulator configuration', () => {
    expect(readAgentConfig(valid)).toMatchObject({
      deviceCode: 'plotter-1',
      transport: 'simulator',
      streamingMode: 'send-response',
    });
  });

  it('rejects unapproved hardware transports', () => {
    expect(() =>
      readAgentConfig({ ...valid, GRBL_TRANSPORT: 'serial' }),
    ).toThrow('No hardware transport is enabled');
  });

  it('rejects production simulator and insecure backend URLs', () => {
    expect(() => readAgentConfig({ ...valid, NODE_ENV: 'production' })).toThrow(
      'cannot run as a production hardware agent',
    );
    expect(() =>
      readAgentConfig({
        ...valid,
        NODE_ENV: 'production',
        PLOTTER_AGENT_BACKEND_URL: 'http://backend.example.com',
      }),
    ).toThrow('must use HTTPS');
  });
});
