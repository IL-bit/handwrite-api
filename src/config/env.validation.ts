import {
  LOG_LEVEL_VALUES,
  NODE_ENV_VALUES,
  TELEGRAM_TRANSPORT_VALUES,
  type EnvironmentVariables,
  type LogLevel,
  type NodeEnvironment,
  type TelegramTransport,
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

function readBoolean(
  name: string,
  value: unknown,
  defaultValue: boolean,
): boolean {
  const normalizedValue = value ?? defaultValue;

  if (normalizedValue === true || normalizedValue === 'true') {
    return true;
  }

  if (normalizedValue === false || normalizedValue === 'false') {
    return false;
  }

  throw new Error(`${name} must be true or false`);
}

function readOptionalString(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const normalizedValue = value.trim();
  return normalizedValue.length > 0 ? normalizedValue : undefined;
}

function readTelegramAdminId(value: unknown): string | undefined {
  const adminId = readOptionalString(value);

  if (adminId === undefined) {
    return undefined;
  }

  if (!/^[1-9]\d*$/.test(adminId)) {
    throw new Error('TELEGRAM_ADMIN_ID must be a positive integer');
  }

  if (BigInt(adminId) > 9_007_199_254_740_991n) {
    throw new Error(
      'TELEGRAM_ADMIN_ID is outside the supported Telegram range',
    );
  }

  return adminId;
}

function readWebhookUrl(value: unknown): string | undefined {
  const webhookUrl = readOptionalString(value);

  if (webhookUrl === undefined) {
    return undefined;
  }

  try {
    const url = new URL(webhookUrl);

    if (url.protocol !== 'https:') {
      throw new Error('Invalid protocol');
    }

    if (url.username !== '' || url.password !== '' || url.hash !== '') {
      throw new Error('Credentials and fragments are not allowed');
    }
  } catch {
    throw new Error('TELEGRAM_WEBHOOK_URL must be a valid HTTPS URL');
  }

  return webhookUrl;
}

function readWebhookSecret(value: unknown): string | undefined {
  const secret = readOptionalString(value);

  if (secret === undefined) {
    return undefined;
  }

  if (
    secret.length < 32 ||
    secret.length > 256 ||
    !/^[A-Za-z0-9_-]+$/.test(secret)
  ) {
    throw new Error(
      'TELEGRAM_WEBHOOK_SECRET must be 32-256 characters using letters, digits, underscore or hyphen',
    );
  }

  return secret;
}

export function validateEnvironment(
  values: Record<string, unknown>,
): EnvironmentVariables {
  const nodeEnvironment = readEnum<NodeEnvironment>(
    'NODE_ENV',
    values.NODE_ENV,
    NODE_ENV_VALUES,
    'development',
  );
  const telegramEnabled = readBoolean(
    'TELEGRAM_ENABLED',
    values.TELEGRAM_ENABLED,
    false,
  );
  const telegramTransport = readEnum<TelegramTransport>(
    'TELEGRAM_TRANSPORT',
    values.TELEGRAM_TRANSPORT,
    TELEGRAM_TRANSPORT_VALUES,
    'polling',
  );
  const telegramBotToken = readOptionalString(values.TELEGRAM_BOT_TOKEN);
  const telegramAdminId = readTelegramAdminId(values.TELEGRAM_ADMIN_ID);
  const telegramWebhookUrl = readWebhookUrl(values.TELEGRAM_WEBHOOK_URL);
  const telegramWebhookSecret = readWebhookSecret(
    values.TELEGRAM_WEBHOOK_SECRET,
  );

  if (telegramEnabled && telegramBotToken === undefined) {
    throw new Error('TELEGRAM_BOT_TOKEN is required when Telegram is enabled');
  }

  if (telegramEnabled && telegramAdminId === undefined) {
    throw new Error('TELEGRAM_ADMIN_ID is required when Telegram is enabled');
  }

  if (
    telegramEnabled &&
    nodeEnvironment === 'production' &&
    telegramTransport !== 'webhook'
  ) {
    throw new Error('Production Telegram transport must be webhook');
  }

  if (
    telegramEnabled &&
    telegramTransport === 'webhook' &&
    (telegramWebhookUrl === undefined || telegramWebhookSecret === undefined)
  ) {
    throw new Error(
      'TELEGRAM_WEBHOOK_URL and TELEGRAM_WEBHOOK_SECRET are required for webhook transport',
    );
  }

  return {
    NODE_ENV: nodeEnvironment,
    HOST: readHost(values.HOST),
    PORT: readPort(values.PORT),
    DATABASE_URL: readDatabaseUrl(values.DATABASE_URL),
    LOG_LEVEL: readEnum<LogLevel>(
      'LOG_LEVEL',
      values.LOG_LEVEL,
      LOG_LEVEL_VALUES,
      'info',
    ),
    TELEGRAM_ENABLED: telegramEnabled,
    TELEGRAM_BOT_TOKEN: telegramBotToken,
    TELEGRAM_ADMIN_ID: telegramAdminId,
    TELEGRAM_TRANSPORT: telegramTransport,
    TELEGRAM_WEBHOOK_URL: telegramWebhookUrl,
    TELEGRAM_WEBHOOK_SECRET: telegramWebhookSecret,
  };
}
