import {
  LOG_LEVEL_VALUES,
  NODE_ENV_VALUES,
  TELEGRAM_TRANSPORT_VALUES,
  STORAGE_PROVIDER_VALUES,
  type EnvironmentVariables,
  type LogLevel,
  type NodeEnvironment,
  type TelegramTransport,
  type StorageProvider,
} from './app.config.js';

const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_PORT = 3000;

function readInteger(
  name: string,
  value: unknown,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number {
  const normalized = value ?? defaultValue;
  if (
    (typeof normalized !== 'string' && typeof normalized !== 'number') ||
    !/^\d+$/.test(`${normalized}`)
  ) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}`,
    );
  }
  const result = Number(normalized);
  if (!Number.isSafeInteger(result) || result < minimum || result > maximum) {
    throw new Error(
      `${name} must be an integer between ${minimum} and ${maximum}`,
    );
  }
  return result;
}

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
  const storageProvider = readEnum<StorageProvider>(
    'STORAGE_PROVIDER',
    values.STORAGE_PROVIDER,
    STORAGE_PROVIDER_VALUES,
    'memory',
  );
  const storageBucket = readOptionalString(values.STORAGE_BUCKET);
  const storageRegion = readOptionalString(values.STORAGE_REGION);
  const storageEndpoint = readOptionalString(values.STORAGE_ENDPOINT);
  const storageAccessKeyId = readOptionalString(values.STORAGE_ACCESS_KEY_ID);
  const storageSecretAccessKey = readOptionalString(
    values.STORAGE_SECRET_ACCESS_KEY,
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

  if (nodeEnvironment === 'production' && storageProvider !== 's3') {
    throw new Error('Production storage provider must be s3');
  }

  if (
    storageProvider === 's3' &&
    (storageBucket === undefined || storageRegion === undefined)
  ) {
    throw new Error('STORAGE_BUCKET and STORAGE_REGION are required for s3');
  }

  if (
    (storageAccessKeyId === undefined) !==
    (storageSecretAccessKey === undefined)
  ) {
    throw new Error(
      'S3 static access key credentials must be configured together',
    );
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
    DOCUMENT_MAX_SIZE_BYTES: readInteger(
      'DOCUMENT_MAX_SIZE_BYTES',
      values.DOCUMENT_MAX_SIZE_BYTES,
      20_000_000,
      1_024,
      50_000_000,
    ),
    DOCUMENT_MAX_ZIP_ENTRIES: readInteger(
      'DOCUMENT_MAX_ZIP_ENTRIES',
      values.DOCUMENT_MAX_ZIP_ENTRIES,
      2_000,
      10,
      10_000,
    ),
    DOCUMENT_MAX_UNCOMPRESSED_BYTES: readInteger(
      'DOCUMENT_MAX_UNCOMPRESSED_BYTES',
      values.DOCUMENT_MAX_UNCOMPRESSED_BYTES,
      100_000_000,
      1_024,
      500_000_000,
    ),
    DOCUMENT_MAX_COMPRESSION_RATIO: readInteger(
      'DOCUMENT_MAX_COMPRESSION_RATIO',
      values.DOCUMENT_MAX_COMPRESSION_RATIO,
      100,
      1,
      1_000,
    ),
    STORAGE_PROVIDER: storageProvider,
    STORAGE_BUCKET: storageBucket,
    STORAGE_REGION: storageRegion,
    STORAGE_ENDPOINT: storageEndpoint,
    STORAGE_ACCESS_KEY_ID: storageAccessKeyId,
    STORAGE_SECRET_ACCESS_KEY: storageSecretAccessKey,
    LIBREOFFICE_PATH: readOptionalString(values.LIBREOFFICE_PATH) ?? 'soffice',
    LIBREOFFICE_TIMEOUT_MS: readInteger(
      'LIBREOFFICE_TIMEOUT_MS',
      values.LIBREOFFICE_TIMEOUT_MS,
      90_000,
      1_000,
      600_000,
    ),
  };
}
