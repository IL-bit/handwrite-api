import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error(
    'TEST_DATABASE_URL is required and must point to a dedicated PostgreSQL test database',
  );
}

process.env.DATABASE_URL = testDatabaseUrl;
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const require = createRequire(import.meta.url);
const prismaCli = require.resolve('prisma/build/index.js');

execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
  env: process.env,
  stdio: 'inherit',
});
