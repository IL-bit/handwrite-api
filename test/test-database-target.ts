const ALLOWED_TEST_DATABASE_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
]);
const ALLOWED_TEST_DATABASE_NAMES = new Set(['handwrite_test']);

type TestDatabaseTargetOptions = {
  allowedHosts?: readonly string[];
  allowedDatabaseNames?: readonly string[];
};

export function validateTestDatabaseUrl(
  value: string,
  options: TestDatabaseTargetOptions = {},
): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid PostgreSQL URL');
  }

  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error('TEST_DATABASE_URL must use the PostgreSQL protocol');
  }
  const allowedHosts = new Set([
    ...ALLOWED_TEST_DATABASE_HOSTS,
    ...(options.allowedHosts ?? []),
  ]);
  if (!allowedHosts.has(url.hostname)) {
    throw new Error(
      `TEST_DATABASE_URL host must be one of: ${[...allowedHosts].join(', ')}`,
    );
  }

  const databaseName = decodeURIComponent(url.pathname.slice(1));
  const allowedDatabaseNames = new Set([
    ...ALLOWED_TEST_DATABASE_NAMES,
    ...(options.allowedDatabaseNames ?? []),
  ]);
  if (!allowedDatabaseNames.has(databaseName)) {
    throw new Error(
      `TEST_DATABASE_URL database must be one of: ${[...allowedDatabaseNames].join(', ')}`,
    );
  }

  return url.toString();
}
