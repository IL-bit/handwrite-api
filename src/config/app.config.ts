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

export type NodeEnvironment = (typeof NODE_ENV_VALUES)[number];
export type LogLevel = (typeof LOG_LEVEL_VALUES)[number];

export interface EnvironmentVariables {
  NODE_ENV: NodeEnvironment;
  HOST: string;
  PORT: number;
  DATABASE_URL: string;
  LOG_LEVEL: LogLevel;
}

export const LOGGER_REDACT_PATHS = [
  'authorization',
  'cookie',
  'password',
  'token',
  'telegramToken',
  'accessToken',
  'refreshToken',
  'DATABASE_URL',
  'databaseUrl',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-telegram-bot-api-secret-token"]',
  'res.headers["set-cookie"]',
  'req.body.password',
  'req.body.token',
  'req.body.telegramToken',
  'req.body.accessToken',
  'req.body.refreshToken',
] as const;
