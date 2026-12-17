export const NODE_ENV_VALUES = ['development', 'test', 'production'] as const;
export const LOG_LEVEL_VALUES = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;
export const TELEGRAM_TRANSPORT_VALUES = ['polling', 'webhook'] as const;
export const STORAGE_PROVIDER_VALUES = ['memory', 's3'] as const;
export const DELIVERY_COMPLETION_POLICY_VALUES = [
  'ADMIN_ONLY',
  'ADMIN_AND_CLIENT',
] as const;

export const PAYMENT_SELF_REVIEW_POLICY_VALUES = [
  'FORBID',
  'ALLOW_WITH_CONFIRMATION',
] as const;

export type NodeEnvironment = (typeof NODE_ENV_VALUES)[number];
export type LogLevel = (typeof LOG_LEVEL_VALUES)[number];
export type TelegramTransport = (typeof TELEGRAM_TRANSPORT_VALUES)[number];
export type StorageProvider = (typeof STORAGE_PROVIDER_VALUES)[number];
export type DeliveryCompletionPolicy =
  (typeof DELIVERY_COMPLETION_POLICY_VALUES)[number];
export type PaymentSelfReviewPolicy =
  (typeof PAYMENT_SELF_REVIEW_POLICY_VALUES)[number];

export interface EnvironmentVariables {
  NODE_ENV: NodeEnvironment;
  HOST: string;
  PORT: number;
  DATABASE_URL: string;
  LOG_LEVEL: LogLevel;
  TELEGRAM_ENABLED: boolean;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_ADMIN_ID?: string;
  TELEGRAM_TRANSPORT: TelegramTransport;
  TELEGRAM_WEBHOOK_URL?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  DOCUMENT_MAX_SIZE_BYTES: number;
  DOCUMENT_MAX_ZIP_ENTRIES: number;
  DOCUMENT_MAX_UNCOMPRESSED_BYTES: number;
  DOCUMENT_MAX_COMPRESSION_RATIO: number;
  STORAGE_PROVIDER: StorageProvider;
  STORAGE_BUCKET?: string;
  STORAGE_REGION?: string;
  STORAGE_ENDPOINT?: string;
  STORAGE_ACCESS_KEY_ID?: string;
  STORAGE_SECRET_ACCESS_KEY?: string;
  STORAGE_FORCE_PATH_STYLE: boolean;
  LIBREOFFICE_PATH: string;
  LIBREOFFICE_TIMEOUT_MS: number;
  PAYMENT_CARD_NUMBER?: string;
  PAYMENT_CARD_RECIPIENT?: string;
  USDT_TRC20_WALLET?: string;
  INVOICE_PAYMENT_WINDOW_SECONDS: number;
  PAYMENT_RECEIPT_MAX_SIZE_BYTES: number;
  PAYMENT_RECEIPT_RETENTION_DAYS?: number;
  PAYMENT_SELF_REVIEW_POLICY: PaymentSelfReviewPolicy;
  HANDWRITING_ENGINE_ENABLED: boolean;
  HANDWRITING_PYTHON_PATH: string;
  HANDWRITING_ENGINE_SCRIPT_PATH: string;
  HANDWRITING_TEMPLATE_FONT_PATH?: string;
  HANDWRITING_MAX_PDF_SIZE_BYTES: number;
  HANDWRITING_PROCESSING_TIMEOUT_MS: number;
  HANDWRITING_PRECHECK_TIMEOUT_MS: number;
  HANDWRITING_MAX_PAID_RETRIES: number;
  HANDWRITING_TEMP_DIRECTORY: string;
  COMPILER_WORKER_ENABLED: boolean;
  COMPILER_WORKER_CONCURRENCY: number;
  COMPILER_JOB_TIMEOUT_MS: number;
  COMPILER_MAX_PAGES: number;
  COMPILER_MAX_CHARACTERS: number;
  COMPILER_MAX_STROKES: number;
  COMPILER_MAX_POINTS: number;
  COMPILER_MAX_ARTIFACT_SIZE_BYTES: number;
  COMPILER_TEMP_DIRECTORY: string;
  PRODUCTION_WORKER_ENABLED: boolean;
  PRODUCTION_WORKER_CONCURRENCY: number;
  /** Generate NC automatically after compilation (printing stays manual). */
  PRODUCTION_AUTO_NC_ENABLED: boolean;
  GCODE_MAX_LINES: number;
  GCODE_MAX_FILE_SIZE_BYTES: number;
  GCODE_GENERATION_TIMEOUT_MS: number;
  ARCHIVE_WORKER_ENABLED: boolean;
  ARCHIVE_MAX_ENTRIES: number;
  ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES: number;
  ARCHIVE_MAX_FILE_SIZE_BYTES: number;
  ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS: number;
  ARCHIVE_DOWNLOAD_CONFIRMATION_REQUIRED: boolean;
  ARCHIVE_DOWNLOAD_TIMEOUT_MS: number;
  DELIVERY_TIMEZONE: string;
  DELIVERY_PROPOSAL_TTL_HOURS: number;
  DELIVERY_REMINDER_BEFORE_MINUTES: number;
  DELIVERY_COMPLETION_POLICY: DeliveryCompletionPolicy;
  PLOTTER_GATEWAY_ENABLED: boolean;
  PLOTTER_GATEWAY_PUBLIC_URL?: string;
  PLOTTER_AGENT_PROTOCOL_VERSION: number;
  PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS: number;
  PLOTTER_AGENT_OFFLINE_AFTER_SECONDS: number;
  PLOTTER_ASSIGNMENT_LEASE_SECONDS: number;
  PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS: number;
  PLOTTER_RUN_ARM_TTL_SECONDS: number;
  PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES: number;
  PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS: number;
  PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS: number;
}

export const LOGGER_REDACT_PATHS = [
  'authorization',
  'cookie',
  'password',
  'token',
  'telegramToken',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_WEBHOOK_SECRET',
  'telegramWebhookSecret',
  'STORAGE_ACCESS_KEY_ID',
  'STORAGE_SECRET_ACCESS_KEY',
  'storageAccessKeyId',
  'storageSecretAccessKey',
  'accessToken',
  'refreshToken',
  'DATABASE_URL',
  'databaseUrl',
  'PAYMENT_CARD_NUMBER',
  'paymentCardNumber',
  'cardNumber',
  'paymentDetailsSnapshot.cardNumber',
  'invoice.paymentDetailsSnapshot.cardNumber',
  'walletAddress',
  'card_number',
  'wallet_address',
  'paymentDetailsSnapshot.walletAddress',
  'invoice.paymentDetailsSnapshot.walletAddress',
  'patch.cardNumber',
  'patch.walletAddress',
  'flowData.patch.cardNumber',
  'flowData.patch.walletAddress',
  'transactionHash',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-telegram-bot-api-secret-token"]',
  'res.headers["set-cookie"]',
  'req.body.password',
  'req.body.token',
  'req.body.enrollmentToken',
  'req.body.leaseToken',
  'leaseToken',
  'agentCredential',
  'credential',
  'req.body.credential',
  'req.body.telegramToken',
  'req.body.accessToken',
  'req.body.refreshToken',
  'req.body.location',
  'req.body.clientResponseMessage',
  'req.body.notebookDescription',
  'storageKey',
  'signedUrl',
] as const;
