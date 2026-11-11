import { isAbsolute, parse, resolve } from 'node:path';

export interface AgentConfig {
  backendUrl: URL;
  deviceCode: string;
  credential: string;
  profileChecksum: string;
  dataDirectory: string;
  pollIntervalMs: number;
  requestTimeoutMs: number;
  ackTimeoutMs: number;
  transport: 'simulator';
  streamingMode: 'send-response';
}

export const AGENT_ENVIRONMENT_VARIABLE_NAMES = [
  'NODE_ENV',
  'PLOTTER_AGENT_BACKEND_URL',
  'PLOTTER_AGENT_DEVICE_CODE',
  'PLOTTER_AGENT_CREDENTIAL',
  'PLOTTER_AGENT_PROFILE_CHECKSUM',
  'PLOTTER_AGENT_DATA_DIRECTORY',
  'PLOTTER_AGENT_POLL_INTERVAL_MS',
  'PLOTTER_AGENT_REQUEST_TIMEOUT_MS',
  'GRBL_TRANSPORT',
  'GRBL_ACK_TIMEOUT_MS',
  'GRBL_STREAMING_MODE',
] as const;

function required(values: NodeJS.ProcessEnv, name: string): string {
  const value = values[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function integer(
  values: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = values[name] ?? String(fallback);
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be an integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} is outside the allowed range`);
  }
  return parsed;
}

export function readAgentConfig(values = process.env): AgentConfig {
  const backendUrl = new URL(required(values, 'PLOTTER_AGENT_BACKEND_URL'));
  const production = values.NODE_ENV === 'production';
  if (production && backendUrl.protocol !== 'https:') {
    throw new Error('Production backend URL must use HTTPS');
  }
  if (!['https:', 'http:'].includes(backendUrl.protocol)) {
    throw new Error('Backend URL must use HTTP or HTTPS');
  }
  if (backendUrl.username || backendUrl.password || backendUrl.hash) {
    throw new Error('Backend URL cannot contain credentials or fragments');
  }
  const dataDirectory = resolve(
    required(values, 'PLOTTER_AGENT_DATA_DIRECTORY'),
  );
  const root = parse(dataDirectory).root;
  if (!isAbsolute(dataDirectory) || dataDirectory === root) {
    throw new Error('Agent data directory must be a dedicated absolute path');
  }
  const transport = values.GRBL_TRANSPORT ?? 'simulator';
  if (transport !== 'simulator') {
    throw new Error(
      'No hardware transport is enabled before the hardware spike',
    );
  }
  if (production) {
    throw new Error(
      'Stage 9A simulator agent cannot run as a production hardware agent',
    );
  }
  if ((values.GRBL_STREAMING_MODE ?? 'send-response') !== 'send-response') {
    throw new Error('Only send-response streaming is supported');
  }
  return {
    backendUrl,
    deviceCode: required(values, 'PLOTTER_AGENT_DEVICE_CODE'),
    credential: required(values, 'PLOTTER_AGENT_CREDENTIAL'),
    profileChecksum: (() => {
      const checksum = required(values, 'PLOTTER_AGENT_PROFILE_CHECKSUM');
      if (!/^[a-f0-9]{64}$/.test(checksum)) {
        throw new Error('PLOTTER_AGENT_PROFILE_CHECKSUM must be SHA-256');
      }
      return checksum;
    })(),
    dataDirectory,
    pollIntervalMs: integer(
      values,
      'PLOTTER_AGENT_POLL_INTERVAL_MS',
      5_000,
      500,
      60_000,
    ),
    requestTimeoutMs: integer(
      values,
      'PLOTTER_AGENT_REQUEST_TIMEOUT_MS',
      10_000,
      1_000,
      120_000,
    ),
    ackTimeoutMs: integer(values, 'GRBL_ACK_TIMEOUT_MS', 5_000, 100, 60_000),
    transport: 'simulator',
    streamingMode: 'send-response',
  };
}
