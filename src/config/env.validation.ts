import {
  LOG_LEVEL_VALUES,
  NODE_ENV_VALUES,
  type EnvironmentVariables,
  type LogLevel,
  type NodeEnvironment,
} from './app.config.js';

const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_PORT = 3000;

function readEnum<T extends string>(
  name: string,
  value: unknown,
  allowedValues: readonly T[],
  defaultValue: T,
): T {
  const normalizedValue = value ?? defaultValue;

  if (
    typeof normalizedValue !== 'string' ||
    !allowedValues.includes(normalizedValue as T)
  ) {
    throw new Error(`${name} must be one of: ${allowedValues.join(', ')}`);
  }

  return normalizedValue as T;
}

function readPort(value: unknown): number {
  const normalizedValue = value ?? DEFAULT_PORT;

  if (
    (typeof normalizedValue !== 'string' &&
      typeof normalizedValue !== 'number') ||
    !/^\d+$/.test(String(normalizedValue))
  ) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  const port = Number(normalizedValue);

  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  return port;
}

function readHost(value: unknown): string {
  const host = value ?? DEFAULT_HOST;

  if (typeof host !== 'string' || host.trim().length === 0) {
    throw new Error('HOST must be a non-empty string');
  }

  return host.trim();
}

function readDatabaseUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('DATABASE_URL is required');
  }

  try {
    const url = new URL(value);

    if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
      throw new Error('Unsupported database protocol');
    }
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL');
  }

  return value;
}

export function validateEnvironment(
  values: Record<string, unknown>,
): EnvironmentVariables {
  return {
    NODE_ENV: readEnum<NodeEnvironment>(
      'NODE_ENV',
      values.NODE_ENV,
      NODE_ENV_VALUES,
      'development',
    ),
    HOST: readHost(values.HOST),
    PORT: readPort(values.PORT),
    DATABASE_URL: readDatabaseUrl(values.DATABASE_URL),
    LOG_LEVEL: readEnum<LogLevel>(
      'LOG_LEVEL',
      values.LOG_LEVEL,
      LOG_LEVEL_VALUES,
      'info',
    ),
  };
}
