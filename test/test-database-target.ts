const ALLOWED_TEST_DATABASE_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
]);
const ALLOWED_TEST_DATABASE_NAMES = new Set(['handwrite_test']);

export function validateTestDatabaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid PostgreSQL URL');
  }

  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error('TEST_DATABASE_URL must use the PostgreSQL protocol');
  }
  if (!ALLOWED_TEST_DATABASE_HOSTS.has(url.hostname)) {
    throw new Error(
      `TEST_DATABASE_URL host must be one of: ${[...ALLOWED_TEST_DATABASE_HOSTS].join(', ')}`,
    );
  }

  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if (!ALLOWED_TEST_DATABASE_NAMES.has(databaseName)) {
    throw new Error(
      `TEST_DATABASE_URL database must be one of: ${[...ALLOWED_TEST_DATABASE_NAMES].join(', ')}`,
    );
  }

  return url.toString();
}
