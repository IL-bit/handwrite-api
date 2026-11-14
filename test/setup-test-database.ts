import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { validateTestDatabaseUrl } from './test-database-target.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error(
    'TEST_DATABASE_URL is required and must point to a dedicated PostgreSQL test database',
  );
}

const remoteTargetAllowed = process.env.ALLOW_REMOTE_TEST_DATABASE === 'true';
const allowedHosts = remoteTargetAllowed
  ? process.env.TEST_DATABASE_ALLOWED_HOSTS?.split(',')
      .map((value) => value.trim())
      .filter(Boolean)
  : undefined;
const allowedDatabaseNames = remoteTargetAllowed
  ? process.env.TEST_DATABASE_ALLOWED_NAMES?.split(',')
      .map((value) => value.trim())
      .filter(Boolean)
  : undefined;

process.env.DATABASE_URL = validateTestDatabaseUrl(testDatabaseUrl, {
  allowedHosts,
  allowedDatabaseNames,
});
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.TELEGRAM_ENABLED = 'false';
process.env.TELEGRAM_ADMIN_ID = '900000001';
process.env.TELEGRAM_TRANSPORT = 'polling';
process.env.COMPILER_WORKER_ENABLED = 'false';
process.env.PRODUCTION_WORKER_ENABLED = 'false';
process.env.ARCHIVE_WORKER_ENABLED = 'false';
process.env.HANDWRITING_ENGINE_ENABLED = 'false';
process.env.PLOTTER_GATEWAY_ENABLED = 'false';

const require = createRequire(import.meta.url);
const prismaCli = require.resolve('prisma/build/index.js');

execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
  env: process.env,
  stdio: 'inherit',
});
