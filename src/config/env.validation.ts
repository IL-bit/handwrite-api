import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import {
  LOG_LEVEL_VALUES,
  NODE_ENV_VALUES,
  TELEGRAM_TRANSPORT_VALUES,
  STORAGE_PROVIDER_VALUES,
  DELIVERY_COMPLETION_POLICY_VALUES,
  type EnvironmentVariables,
  type LogLevel,
  type NodeEnvironment,
  type TelegramTransport,
  type StorageProvider,
  type DeliveryCompletionPolicy,
} from './app.config.js';

const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_PORT = 3000;

export const ENVIRONMENT_VARIABLE_NAMES = [
  'NODE_ENV',
  'HOST',
  'PORT',
  'DATABASE_URL',
  'LOG_LEVEL',
  'TELEGRAM_ENABLED',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_ADMIN_ID',
  'TELEGRAM_TRANSPORT',
  'TELEGRAM_WEBHOOK_URL',
  'TELEGRAM_WEBHOOK_SECRET',
  'DOCUMENT_MAX_SIZE_BYTES',
  'DOCUMENT_MAX_ZIP_ENTRIES',
  'DOCUMENT_MAX_UNCOMPRESSED_BYTES',
  'DOCUMENT_MAX_COMPRESSION_RATIO',
  'STORAGE_PROVIDER',
  'STORAGE_BUCKET',
  'STORAGE_REGION',
  'STORAGE_ENDPOINT',
  'STORAGE_ACCESS_KEY_ID',
  'STORAGE_SECRET_ACCESS_KEY',
  'LIBREOFFICE_PATH',
  'LIBREOFFICE_TIMEOUT_MS',
  'PAYMENT_CARD_NUMBER',
  'PAYMENT_CARD_RECIPIENT',
  'USDT_TRC20_WALLET',
  'CATALOG_INITIAL_TOOL_CODE',
  'CATALOG_INITIAL_TOOL_DISPLAY_NAME',
  'CATALOG_INITIAL_TOOL_TYPE',
  'CATALOG_INITIAL_TOOL_COLOR',
  'CATALOG_INITIAL_TOOL_VARIANT',
  'CATALOG_INITIAL_TOOL_MAIN_TEXT_PRICE_KGS',
  'CATALOG_INITIAL_TOOL_HEADINGS_PRICE_KGS',
  'CATALOG_INITIAL_TOOL_LABELS_PRICE_KGS',
  'CATALOG_INITIAL_TOOL_EMPHASIS_PRICE_KGS',
  'CATALOG_INITIAL_TOOL_DRAWINGS_PRICE_KGS',
  'CATALOG_INITIAL_MEDIA_CODE',
  'CATALOG_INITIAL_MEDIA_DISPLAY_NAME',
  'CATALOG_INITIAL_MEDIA_PRICE_KGS',
  'INVOICE_PAYMENT_WINDOW_SECONDS',
  'PAYMENT_RECEIPT_MAX_SIZE_BYTES',
  'PAYMENT_RECEIPT_RETENTION_DAYS',
  'HANDWRITING_ENGINE_ENABLED',
  'HANDWRITING_PYTHON_PATH',
  'HANDWRITING_ENGINE_SCRIPT_PATH',
  'HANDWRITING_TEMPLATE_FONT_PATH',
  'HANDWRITING_MAX_PDF_SIZE_BYTES',
  'HANDWRITING_PROCESSING_TIMEOUT_MS',
  'HANDWRITING_TEMP_DIRECTORY',
  'COMPILER_WORKER_ENABLED',
  'COMPILER_WORKER_CONCURRENCY',
  'COMPILER_JOB_TIMEOUT_MS',
  'COMPILER_MAX_PAGES',
  'COMPILER_MAX_CHARACTERS',
  'COMPILER_MAX_STROKES',
  'COMPILER_MAX_POINTS',
  'COMPILER_MAX_ARTIFACT_SIZE_BYTES',
  'COMPILER_TEMP_DIRECTORY',
  'PRODUCTION_WORKER_ENABLED',
  'PRODUCTION_WORKER_CONCURRENCY',
  'GCODE_MAX_LINES',
  'GCODE_MAX_FILE_SIZE_BYTES',
  'GCODE_GENERATION_TIMEOUT_MS',
  'ARCHIVE_WORKER_ENABLED',
  'ARCHIVE_MAX_ENTRIES',
  'ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES',
  'ARCHIVE_MAX_FILE_SIZE_BYTES',
  'ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS',
  'ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED',
  'ARCHIVE_DOWNLOAD_TIMEOUT_MS',
  'DELIVERY_TIMEZONE',
  'DELIVERY_PROPOSAL_TTL_HOURS',
  'DELIVERY_REMINDER_BEFORE_MINUTES',
  'DELIVERY_COMPLETION_POLICY',
  'PLOTTER_GATEWAY_ENABLED',
  'PLOTTER_GATEWAY_PUBLIC_URL',
  'PLOTTER_AGENT_PROTOCOL_VERSION',
  'PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS',
  'PLOTTER_AGENT_OFFLINE_AFTER_SECONDS',
  'PLOTTER_ASSIGNMENT_LEASE_SECONDS',
  'PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS',
  'PLOTTER_RUN_ARM_TTL_SECONDS',
  'PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES',
  'PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS',
  'PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS',
] as const;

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

function readRequiredTrue(name: string, value: unknown): true {
  if (!readBoolean(name, value, true)) {
    throw new Error(`${name} must remain true`);
  }
  return true;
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

function readOptionalToolType(value: unknown): 'PEN' | 'PENCIL' | undefined {
  const type = readOptionalString(value);
  if (type === undefined || type === 'PEN' || type === 'PENCIL') return type;
  throw new Error('CATALOG_INITIAL_TOOL_TYPE must be PEN or PENCIL');
}

function readTimezone(value: unknown): string {
  const timezone = readOptionalString(value) ?? 'Asia/Bishkek';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
  } catch {
    throw new Error('DELIVERY_TIMEZONE must be a valid IANA timezone');
  }
  return timezone;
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

function readHttpsUrl(name: string, value: unknown): string | undefined {
  const raw = readOptionalString(value);
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      url.hash !== '' ||
      url.search !== ''
    ) {
      throw new Error('Invalid URL');
    }
    return url.toString().replace(/\/$/, '');
  } catch {
    throw new Error(`${name} must be a public HTTPS URL`);
  }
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

function readPaymentCardNumber(value: unknown): string | undefined {
  const cardNumber = readOptionalString(value);
  if (cardNumber === undefined) return undefined;
  const normalized = cardNumber.replace(/[ -]/g, '');
  const digits = [...normalized].map(Number);
  const checksum = digits
    .reverse()
    .reduce(
      (sum, digit, index) =>
        sum +
        (index % 2 === 0
          ? digit
          : Math.floor((digit * 2) / 10) + ((digit * 2) % 10)),
      0,
    );
  if (!/^\d{12,19}$/.test(normalized) || checksum % 10 !== 0) {
    throw new Error('PAYMENT_CARD_NUMBER has an invalid format');
  }
  return normalized;
}

function decodeBase58(value: string): Buffer | null {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let number = 0n;
  for (const character of value) {
    const index = alphabet.indexOf(character);
    if (index < 0) return null;
    number = number * 58n + BigInt(index);
  }
  let hex = number.toString(16);
  if (hex.length % 2 !== 0) hex = `0${hex}`;
  const decoded = hex === '00' ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  const leadingZeroes = value.match(/^1*/)?.[0].length ?? 0;
  return Buffer.concat([Buffer.alloc(leadingZeroes), decoded]);
}

function hasValidTronChecksum(wallet: string): boolean {
  const decoded = decodeBase58(wallet);
  if (decoded === null || decoded.length !== 25 || decoded[0] !== 0x41) {
    return false;
  }
  const payload = decoded.subarray(0, 21);
  const expected = decoded.subarray(21);
  const first = createHash('sha256').update(payload).digest();
  const actual = createHash('sha256').update(first).digest().subarray(0, 4);
  return actual.equals(expected);
}

function readTrc20Wallet(value: unknown): string | undefined {
  const wallet = readOptionalString(value);
  if (wallet === undefined) return undefined;
  if (
    !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(wallet) ||
    !hasValidTronChecksum(wallet)
  ) {
    throw new Error('USDT_TRC20_WALLET has an invalid format');
  }
  return wallet;
}

function readOptionalInteger(
  name: string,
  value: unknown,
  minimum: number,
  maximum: number,
): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return readInteger(name, value, minimum, minimum, maximum);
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
  const paymentCardNumber = readPaymentCardNumber(values.PAYMENT_CARD_NUMBER);
  const paymentCardRecipient = readOptionalString(
    values.PAYMENT_CARD_RECIPIENT,
  );
  const usdtTrc20Wallet = readTrc20Wallet(values.USDT_TRC20_WALLET);
  const plotterGatewayEnabled = readBoolean(
    'PLOTTER_GATEWAY_ENABLED',
    values.PLOTTER_GATEWAY_ENABLED,
    false,
  );
  const plotterGatewayPublicUrl = readHttpsUrl(
    'PLOTTER_GATEWAY_PUBLIC_URL',
    values.PLOTTER_GATEWAY_PUBLIC_URL,
  );
  const heartbeatInterval = readInteger(
    'PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS',
    values.PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS,
    15,
    5,
    300,
  );
  const offlineAfter = readInteger(
    'PLOTTER_AGENT_OFFLINE_AFTER_SECONDS',
    values.PLOTTER_AGENT_OFFLINE_AFTER_SECONDS,
    60,
    10,
    3_600,
  );
  const leaseSeconds = readInteger(
    'PLOTTER_ASSIGNMENT_LEASE_SECONDS',
    values.PLOTTER_ASSIGNMENT_LEASE_SECONDS,
    90,
    30,
    3_600,
  );
  const renewBefore = readInteger(
    'PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS',
    values.PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS,
    30,
    5,
    1_800,
  );

  if (offlineAfter <= heartbeatInterval) {
    throw new Error(
      'PLOTTER_AGENT_OFFLINE_AFTER_SECONDS must exceed heartbeat interval',
    );
  }
  if (leaseSeconds <= renewBefore * 2) {
    throw new Error(
      'PLOTTER_ASSIGNMENT_LEASE_SECONDS must exceed twice the renew interval',
    );
  }
  if (
    plotterGatewayEnabled &&
    nodeEnvironment === 'production' &&
    plotterGatewayPublicUrl === undefined
  ) {
    throw new Error(
      'PLOTTER_GATEWAY_PUBLIC_URL is required when the gateway is enabled in production',
    );
  }

  if (paymentCardRecipient !== undefined && paymentCardNumber === undefined) {
    throw new Error(
      'PAYMENT_CARD_NUMBER is required when a card recipient is configured',
    );
  }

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
    nodeEnvironment === 'production' &&
    (values.DELIVERY_PROPOSAL_TTL_HOURS === undefined ||
      values.DELIVERY_REMINDER_BEFORE_MINUTES === undefined ||
      values.DELIVERY_COMPLETION_POLICY === undefined)
  ) {
    throw new Error(
      'Production delivery TTL, reminder and completion policy must be explicitly configured',
    );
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
    PAYMENT_CARD_NUMBER: paymentCardNumber,
    PAYMENT_CARD_RECIPIENT: paymentCardRecipient,
    USDT_TRC20_WALLET: usdtTrc20Wallet,
    CATALOG_INITIAL_TOOL_CODE: readOptionalString(
      values.CATALOG_INITIAL_TOOL_CODE,
    ),
    CATALOG_INITIAL_TOOL_DISPLAY_NAME: readOptionalString(
      values.CATALOG_INITIAL_TOOL_DISPLAY_NAME,
    ),
    CATALOG_INITIAL_TOOL_TYPE: readOptionalToolType(
      values.CATALOG_INITIAL_TOOL_TYPE,
    ),
    CATALOG_INITIAL_TOOL_COLOR: readOptionalString(
      values.CATALOG_INITIAL_TOOL_COLOR,
    ),
    CATALOG_INITIAL_TOOL_VARIANT: readOptionalString(
      values.CATALOG_INITIAL_TOOL_VARIANT,
    ),
    CATALOG_INITIAL_TOOL_MAIN_TEXT_PRICE_KGS: readOptionalString(
      values.CATALOG_INITIAL_TOOL_MAIN_TEXT_PRICE_KGS,
    ),
    CATALOG_INITIAL_TOOL_HEADINGS_PRICE_KGS: readOptionalString(
      values.CATALOG_INITIAL_TOOL_HEADINGS_PRICE_KGS,
    ),
    CATALOG_INITIAL_TOOL_LABELS_PRICE_KGS: readOptionalString(
      values.CATALOG_INITIAL_TOOL_LABELS_PRICE_KGS,
    ),
    CATALOG_INITIAL_TOOL_EMPHASIS_PRICE_KGS: readOptionalString(
      values.CATALOG_INITIAL_TOOL_EMPHASIS_PRICE_KGS,
    ),
    CATALOG_INITIAL_TOOL_DRAWINGS_PRICE_KGS: readOptionalString(
      values.CATALOG_INITIAL_TOOL_DRAWINGS_PRICE_KGS,
    ),
    CATALOG_INITIAL_MEDIA_CODE: readOptionalString(
      values.CATALOG_INITIAL_MEDIA_CODE,
    ),
    CATALOG_INITIAL_MEDIA_DISPLAY_NAME: readOptionalString(
      values.CATALOG_INITIAL_MEDIA_DISPLAY_NAME,
    ),
    CATALOG_INITIAL_MEDIA_PRICE_KGS: readOptionalString(
      values.CATALOG_INITIAL_MEDIA_PRICE_KGS,
    ),
    INVOICE_PAYMENT_WINDOW_SECONDS: readInteger(
      'INVOICE_PAYMENT_WINDOW_SECONDS',
      values.INVOICE_PAYMENT_WINDOW_SECONDS,
      600,
      60,
      86_400,
    ),
    PAYMENT_RECEIPT_MAX_SIZE_BYTES: readInteger(
      'PAYMENT_RECEIPT_MAX_SIZE_BYTES',
      values.PAYMENT_RECEIPT_MAX_SIZE_BYTES,
      0,
      0,
      20_000_000,
    ),
    PAYMENT_RECEIPT_RETENTION_DAYS: readOptionalInteger(
      'PAYMENT_RECEIPT_RETENTION_DAYS',
      values.PAYMENT_RECEIPT_RETENTION_DAYS,
      1,
      3650,
    ),
    HANDWRITING_ENGINE_ENABLED: readBoolean(
      'HANDWRITING_ENGINE_ENABLED',
      values.HANDWRITING_ENGINE_ENABLED,
      true,
    ),
    HANDWRITING_PYTHON_PATH:
      readOptionalString(values.HANDWRITING_PYTHON_PATH) ?? 'python',
    HANDWRITING_ENGINE_SCRIPT_PATH:
      readOptionalString(values.HANDWRITING_ENGINE_SCRIPT_PATH) ??
      'handwriting-engine/worker.py',
    HANDWRITING_TEMPLATE_FONT_PATH: readOptionalString(
      values.HANDWRITING_TEMPLATE_FONT_PATH,
    ),
    HANDWRITING_MAX_PDF_SIZE_BYTES: readInteger(
      'HANDWRITING_MAX_PDF_SIZE_BYTES',
      values.HANDWRITING_MAX_PDF_SIZE_BYTES,
      20_000_000,
      1_000_000,
      20_000_000,
    ),
    HANDWRITING_PROCESSING_TIMEOUT_MS: readInteger(
      'HANDWRITING_PROCESSING_TIMEOUT_MS',
      values.HANDWRITING_PROCESSING_TIMEOUT_MS,
      600_000,
      10_000,
      3_600_000,
    ),
    HANDWRITING_TEMP_DIRECTORY:
      readOptionalString(values.HANDWRITING_TEMP_DIRECTORY) ?? tmpdir(),
    COMPILER_WORKER_ENABLED: readBoolean(
      'COMPILER_WORKER_ENABLED',
      values.COMPILER_WORKER_ENABLED,
      true,
    ),
    COMPILER_WORKER_CONCURRENCY: readInteger(
      'COMPILER_WORKER_CONCURRENCY',
      values.COMPILER_WORKER_CONCURRENCY,
      1,
      1,
      8,
    ),
    COMPILER_JOB_TIMEOUT_MS: readInteger(
      'COMPILER_JOB_TIMEOUT_MS',
      values.COMPILER_JOB_TIMEOUT_MS,
      120_000,
      1_000,
      3_600_000,
    ),
    COMPILER_MAX_PAGES: readInteger(
      'COMPILER_MAX_PAGES',
      values.COMPILER_MAX_PAGES,
      100,
      1,
      1_000,
    ),
    COMPILER_MAX_CHARACTERS: readInteger(
      'COMPILER_MAX_CHARACTERS',
      values.COMPILER_MAX_CHARACTERS,
      250_000,
      1,
      2_000_000,
    ),
    COMPILER_MAX_STROKES: readInteger(
      'COMPILER_MAX_STROKES',
      values.COMPILER_MAX_STROKES,
      1_000_000,
      1,
      5_000_000,
    ),
    COMPILER_MAX_POINTS: readInteger(
      'COMPILER_MAX_POINTS',
      values.COMPILER_MAX_POINTS,
      2_000_000,
      2,
      10_000_000,
    ),
    COMPILER_MAX_ARTIFACT_SIZE_BYTES: readInteger(
      'COMPILER_MAX_ARTIFACT_SIZE_BYTES',
      values.COMPILER_MAX_ARTIFACT_SIZE_BYTES,
      10_000_000,
      1_024,
      100_000_000,
    ),
    COMPILER_TEMP_DIRECTORY:
      readOptionalString(values.COMPILER_TEMP_DIRECTORY) ?? tmpdir(),
    PRODUCTION_WORKER_ENABLED: readBoolean(
      'PRODUCTION_WORKER_ENABLED',
      values.PRODUCTION_WORKER_ENABLED,
      true,
    ),
    PRODUCTION_WORKER_CONCURRENCY: readInteger(
      'PRODUCTION_WORKER_CONCURRENCY',
      values.PRODUCTION_WORKER_CONCURRENCY,
      1,
      1,
      1,
    ),
    GCODE_MAX_LINES: readInteger(
      'GCODE_MAX_LINES',
      values.GCODE_MAX_LINES,
      1_000_000,
      10,
      5_000_000,
    ),
    GCODE_MAX_FILE_SIZE_BYTES: readInteger(
      'GCODE_MAX_FILE_SIZE_BYTES',
      values.GCODE_MAX_FILE_SIZE_BYTES,
      50_000_000,
      1_024,
      250_000_000,
    ),
    GCODE_GENERATION_TIMEOUT_MS: readInteger(
      'GCODE_GENERATION_TIMEOUT_MS',
      values.GCODE_GENERATION_TIMEOUT_MS,
      120_000,
      1_000,
      3_600_000,
    ),
    ARCHIVE_WORKER_ENABLED: readBoolean(
      'ARCHIVE_WORKER_ENABLED',
      values.ARCHIVE_WORKER_ENABLED,
      true,
    ),
    ARCHIVE_MAX_ENTRIES: readInteger(
      'ARCHIVE_MAX_ENTRIES',
      values.ARCHIVE_MAX_ENTRIES,
      500,
      3,
      10_000,
    ),
    ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES: readInteger(
      'ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES',
      values.ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES,
      250_000_000,
      1_024,
      2_000_000_000,
    ),
    ARCHIVE_MAX_FILE_SIZE_BYTES: readInteger(
      'ARCHIVE_MAX_FILE_SIZE_BYTES',
      values.ARCHIVE_MAX_FILE_SIZE_BYTES,
      100_000_000,
      1_024,
      1_000_000_000,
    ),
    ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS: readInteger(
      'ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS',
      values.ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS,
      48,
      48,
      48,
    ),
    ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED: readRequiredTrue(
      'ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED',
      values.ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED,
    ),
    ARCHIVE_DOWNLOAD_TIMEOUT_MS: readInteger(
      'ARCHIVE_DOWNLOAD_TIMEOUT_MS',
      values.ARCHIVE_DOWNLOAD_TIMEOUT_MS,
      900_000,
      10_000,
      3_600_000,
    ),
    DELIVERY_TIMEZONE: readTimezone(values.DELIVERY_TIMEZONE),
    DELIVERY_PROPOSAL_TTL_HOURS: readInteger(
      'DELIVERY_PROPOSAL_TTL_HOURS',
      values.DELIVERY_PROPOSAL_TTL_HOURS,
      24,
      1,
      720,
    ),
    DELIVERY_REMINDER_BEFORE_MINUTES: readInteger(
      'DELIVERY_REMINDER_BEFORE_MINUTES',
      values.DELIVERY_REMINDER_BEFORE_MINUTES,
      120,
      5,
      10_080,
    ),
    DELIVERY_COMPLETION_POLICY: readEnum<DeliveryCompletionPolicy>(
      'DELIVERY_COMPLETION_POLICY',
      values.DELIVERY_COMPLETION_POLICY,
      DELIVERY_COMPLETION_POLICY_VALUES,
      'ADMIN_AND_CLIENT',
    ),
    PLOTTER_GATEWAY_ENABLED: plotterGatewayEnabled,
    PLOTTER_GATEWAY_PUBLIC_URL: plotterGatewayPublicUrl,
    PLOTTER_AGENT_PROTOCOL_VERSION: readInteger(
      'PLOTTER_AGENT_PROTOCOL_VERSION',
      values.PLOTTER_AGENT_PROTOCOL_VERSION,
      1,
      1,
      1,
    ),
    PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS: heartbeatInterval,
    PLOTTER_AGENT_OFFLINE_AFTER_SECONDS: offlineAfter,
    PLOTTER_ASSIGNMENT_LEASE_SECONDS: leaseSeconds,
    PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS: renewBefore,
    PLOTTER_RUN_ARM_TTL_SECONDS: readInteger(
      'PLOTTER_RUN_ARM_TTL_SECONDS',
      values.PLOTTER_RUN_ARM_TTL_SECONDS,
      300,
      30,
      1_800,
    ),
    PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES: readInteger(
      'PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES',
      values.PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES,
      16_384,
      1_024,
      65_536,
    ),
    PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS: readInteger(
      'PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS',
      values.PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS,
      300,
      30,
      3_600,
    ),
    PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS: readInteger(
      'PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS',
      values.PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS,
      600,
      60,
      3_600,
    ),
  };
}
