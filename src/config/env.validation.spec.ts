import { validateEnvironment } from './env.validation.js';

const VALID_ENVIRONMENT = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '4000',
  DATABASE_URL: 'postgresql://user:password@localhost:5432/handwrite_test',
  LOG_LEVEL: 'warn',
};

describe('validateEnvironment', () => {
  it('parses a valid environment', () => {
    expect(validateEnvironment(VALID_ENVIRONMENT)).toEqual({
      ...VALID_ENVIRONMENT,
      PORT: 4000,
      TELEGRAM_ENABLED: false,
      TELEGRAM_BOT_TOKEN: undefined,
      TELEGRAM_ADMIN_ID: undefined,
      TELEGRAM_TRANSPORT: 'polling',
      TELEGRAM_WEBHOOK_URL: undefined,
      TELEGRAM_WEBHOOK_SECRET: undefined,
      DOCUMENT_MAX_SIZE_BYTES: 20_000_000,
      DOCUMENT_MAX_ZIP_ENTRIES: 2_000,
      DOCUMENT_MAX_UNCOMPRESSED_BYTES: 100_000_000,
      DOCUMENT_MAX_COMPRESSION_RATIO: 100,
      STORAGE_PROVIDER: 'memory',
      STORAGE_BUCKET: undefined,
      STORAGE_REGION: undefined,
      STORAGE_ENDPOINT: undefined,
      STORAGE_ACCESS_KEY_ID: undefined,
      STORAGE_SECRET_ACCESS_KEY: undefined,
      STORAGE_FORCE_PATH_STYLE: false,
      LIBREOFFICE_PATH: 'soffice',
      LIBREOFFICE_TIMEOUT_MS: 90_000,
      PAYMENT_CARD_NUMBER: undefined,
      PAYMENT_CARD_RECIPIENT: undefined,
      USDT_TRC20_WALLET: undefined,
      INVOICE_PAYMENT_WINDOW_SECONDS: 600,
      PAYMENT_RECEIPT_MAX_SIZE_BYTES: 10_000_000,
      PAYMENT_RECEIPT_RETENTION_DAYS: 180,
      PAYMENT_SELF_REVIEW_POLICY: 'ALLOW_WITH_CONFIRMATION',
      HANDWRITING_ENGINE_ENABLED: true,
      // `python`, or handwriting-engine/.venv after the engine install script.
      HANDWRITING_PYTHON_PATH: expect.stringMatching(
        /^python$|handwriting-engine[\\/]\.venv[\\/]/,
      ),
      HANDWRITING_ENGINE_SCRIPT_PATH: 'handwriting-engine/worker.py',
      HANDWRITING_TEMPLATE_FONT_PATH: undefined,
      HANDWRITING_MAX_PDF_SIZE_BYTES: 20_000_000,
      HANDWRITING_PROCESSING_TIMEOUT_MS: 600_000,
      HANDWRITING_PRECHECK_TIMEOUT_MS: 120_000,
      HANDWRITING_MAX_PAID_RETRIES: 3,
      HANDWRITING_TEMP_DIRECTORY: expect.any(String),
      COMPILER_WORKER_ENABLED: true,
      COMPILER_WORKER_CONCURRENCY: 1,
      COMPILER_JOB_TIMEOUT_MS: 120_000,
      COMPILER_MAX_PAGES: 100,
      COMPILER_MAX_CHARACTERS: 250_000,
      COMPILER_MAX_STROKES: 1_000_000,
      COMPILER_MAX_POINTS: 2_000_000,
      COMPILER_MAX_ARTIFACT_SIZE_BYTES: 10_000_000,
      COMPILER_TEMP_DIRECTORY: expect.any(String),
      PRODUCTION_WORKER_ENABLED: true,
      PRODUCTION_WORKER_CONCURRENCY: 1,
      PRODUCTION_AUTO_NC_ENABLED: false,
      GCODE_MAX_LINES: 1_000_000,
      GCODE_MAX_FILE_SIZE_BYTES: 50_000_000,
      GCODE_GENERATION_TIMEOUT_MS: 120_000,
      ARCHIVE_WORKER_ENABLED: true,
      ARCHIVE_MAX_ENTRIES: 500,
      ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES: 250_000_000,
      ARCHIVE_MAX_FILE_SIZE_BYTES: 100_000_000,
      ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS: 48,
      ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED: true,
      ARCHIVE_DOWNLOAD_TIMEOUT_MS: 900_000,
      DELIVERY_TIMEZONE: 'Asia/Bishkek',
      DELIVERY_PROPOSAL_TTL_HOURS: 24,
      DELIVERY_REMINDER_BEFORE_MINUTES: 120,
      DELIVERY_COMPLETION_POLICY: 'ADMIN_AND_CLIENT',
      PLOTTER_GATEWAY_ENABLED: false,
      PLOTTER_GATEWAY_PUBLIC_URL: undefined,
      PLOTTER_AGENT_PROTOCOL_VERSION: 1,
      PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS: 15,
      PLOTTER_AGENT_OFFLINE_AFTER_SECONDS: 60,
      PLOTTER_ASSIGNMENT_LEASE_SECONDS: 90,
      PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS: 30,
      PLOTTER_RUN_ARM_TTL_SECONDS: 300,
      PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES: 16_384,
      PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS: 300,
      PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS: 600,
    });
  });

  it('validates enabled webhook configuration', () => {
    expect(
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        NODE_ENV: 'production',
        TELEGRAM_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: 'placeholder',
        TELEGRAM_ADMIN_ID: '9007199254740991',
        TELEGRAM_TRANSPORT: 'webhook',
        TELEGRAM_WEBHOOK_URL: 'https://example.com/telegram/webhook',
        TELEGRAM_WEBHOOK_SECRET: 'a_secure_random_webhook_secret_1234',
        STORAGE_PROVIDER: 's3',
        STORAGE_BUCKET: 'handwrite-private',
        STORAGE_REGION: 'us-east-1',
        DELIVERY_PROPOSAL_TTL_HOURS: '24',
        DELIVERY_REMINDER_BEFORE_MINUTES: '120',
        DELIVERY_COMPLETION_POLICY: 'ADMIN_AND_CLIENT',
      }),
    ).toEqual(
      expect.objectContaining({
        TELEGRAM_ENABLED: true,
        TELEGRAM_ADMIN_ID: '9007199254740991',
        TELEGRAM_TRANSPORT: 'webhook',
      }),
    );
  });

  it('uses virtual-hosted S3 URLs unless path style is requested', () => {
    expect(validateEnvironment(VALID_ENVIRONMENT)).toEqual(
      expect.objectContaining({ STORAGE_FORCE_PATH_STYLE: false }),
    );
    expect(
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        STORAGE_FORCE_PATH_STYLE: 'true',
      }),
    ).toEqual(expect.objectContaining({ STORAGE_FORCE_PATH_STYLE: true }));
  });

  it('rejects polling in production when Telegram is enabled', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        NODE_ENV: 'production',
        TELEGRAM_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: 'placeholder',
        TELEGRAM_ADMIN_ID: '42',
      }),
    ).toThrow('Production Telegram transport must be webhook');
  });

  it('requires a public HTTPS gateway URL when enabled in production', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        NODE_ENV: 'production',
        STORAGE_PROVIDER: 's3',
        STORAGE_BUCKET: 'private',
        STORAGE_REGION: 'us-east-1',
        DELIVERY_PROPOSAL_TTL_HOURS: '24',
        DELIVERY_REMINDER_BEFORE_MINUTES: '120',
        DELIVERY_COMPLETION_POLICY: 'ADMIN_AND_CLIENT',
        PLOTTER_GATEWAY_ENABLED: 'true',
      }),
    ).toThrow('PLOTTER_GATEWAY_PUBLIC_URL is required');
  });

  it('validates heartbeat and lease timing relationships', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS: '60',
        PLOTTER_AGENT_OFFLINE_AFTER_SECONDS: '60',
      }),
    ).toThrow('must exceed heartbeat interval');
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PLOTTER_ASSIGNMENT_LEASE_SECONDS: '60',
        PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS: '30',
      }),
    ).toThrow('must exceed twice the renew interval');
  });

  it('requires Telegram secrets only when the bot is enabled', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        TELEGRAM_ENABLED: 'true',
      }),
    ).toThrow('TELEGRAM_BOT_TOKEN is required');
  });

  it('rejects a missing database URL without exposing another value', () => {
    expect(() =>
      validateEnvironment({ ...VALID_ENVIRONMENT, DATABASE_URL: undefined }),
    ).toThrow('DATABASE_URL is required');
  });

  it.each(['0', '65536', '3000invalid'])('rejects invalid PORT %s', (port) => {
    expect(() =>
      validateEnvironment({ ...VALID_ENVIRONMENT, PORT: port }),
    ).toThrow('PORT must be an integer between 1 and 65535');
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        NODE_ENV: 'staging',
      }),
    ).toThrow('NODE_ENV must be one of');
  });

  it('rejects an unknown LOG_LEVEL', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        LOG_LEVEL: 'verbose',
      }),
    ).toThrow('LOG_LEVEL must be one of');
  });

  it('validates payment details without exposing them in errors', () => {
    expect(
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_CARD_NUMBER: '4111 1111 1111 1111',
        PAYMENT_CARD_RECIPIENT: 'TEST RECIPIENT',
      }),
    ).toEqual(
      expect.objectContaining({ PAYMENT_CARD_NUMBER: '4111111111111111' }),
    );

    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_CARD_NUMBER: 'not-a-card',
      }),
    ).toThrow('PAYMENT_CARD_NUMBER has an invalid format');

    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        USDT_TRC20_WALLET: 'invalid',
      }),
    ).toThrow('USDT_TRC20_WALLET has an invalid format');
  });

  it('defaults bank receipt limits so an enabled card is visible to clients', () => {
    const empty = validateEnvironment({
      ...VALID_ENVIRONMENT,
      PAYMENT_RECEIPT_MAX_SIZE_BYTES: '',
      PAYMENT_RECEIPT_RETENTION_DAYS: '',
    });
    expect(empty.PAYMENT_RECEIPT_MAX_SIZE_BYTES).toBe(10_000_000);
    expect(empty.PAYMENT_RECEIPT_RETENTION_DAYS).toBe(180);

    const explicit = validateEnvironment({
      ...VALID_ENVIRONMENT,
      PAYMENT_RECEIPT_MAX_SIZE_BYTES: '0',
      PAYMENT_RECEIPT_RETENTION_DAYS: '3650',
    });
    expect(explicit.PAYMENT_RECEIPT_MAX_SIZE_BYTES).toBe(0);
    expect(explicit.PAYMENT_RECEIPT_RETENTION_DAYS).toBe(3650);
    expect(
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_RECEIPT_MAX_SIZE_BYTES: '20000000',
        PAYMENT_RECEIPT_RETENTION_DAYS: '1',
      }).PAYMENT_RECEIPT_MAX_SIZE_BYTES,
    ).toBe(20_000_000);

    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_RECEIPT_MAX_SIZE_BYTES: '20000001',
      }),
    ).toThrow(
      'PAYMENT_RECEIPT_MAX_SIZE_BYTES must be an integer between 0 and 20000000',
    );
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_RECEIPT_RETENTION_DAYS: '0',
      }),
    ).toThrow(
      'PAYMENT_RECEIPT_RETENTION_DAYS must be an integer between 1 and 3650',
    );
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_RECEIPT_RETENTION_DAYS: '3651',
      }),
    ).toThrow(
      'PAYMENT_RECEIPT_RETENTION_DAYS must be an integer between 1 and 3650',
    );
  });

  it('keeps archive confirmation and 48-hour retention fail-closed', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED: 'false',
      }),
    ).toThrow('ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED must remain true');
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS: '24',
      }),
    ).toThrow('ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS must be an integer');
  });

  it('validates delivery timezone and completion policy', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        DELIVERY_TIMEZONE: 'not/a-zone',
      }),
    ).toThrow('DELIVERY_TIMEZONE must be a valid IANA timezone');
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        DELIVERY_COMPLETION_POLICY: 'CLIENT_ONLY',
      }),
    ).toThrow('DELIVERY_COMPLETION_POLICY must be one of');
  });

  it('validates the payment self-review policy', () => {
    expect(
      validateEnvironment(VALID_ENVIRONMENT).PAYMENT_SELF_REVIEW_POLICY,
    ).toBe('ALLOW_WITH_CONFIRMATION');
    expect(
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_SELF_REVIEW_POLICY: '',
      }).PAYMENT_SELF_REVIEW_POLICY,
    ).toBe('ALLOW_WITH_CONFIRMATION');
    expect(
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_SELF_REVIEW_POLICY: 'FORBID',
      }).PAYMENT_SELF_REVIEW_POLICY,
    ).toBe('FORBID');
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        PAYMENT_SELF_REVIEW_POLICY: 'ALLOW',
      }),
    ).toThrow('PAYMENT_SELF_REVIEW_POLICY must be one of');
  });

  it('requires delivery business policy explicitly in production', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        NODE_ENV: 'production',
        STORAGE_PROVIDER: 's3',
        STORAGE_BUCKET: 'private',
        STORAGE_REGION: 'us-east-1',
      }),
    ).toThrow('Production delivery TTL, reminder and completion policy');
  });
});
