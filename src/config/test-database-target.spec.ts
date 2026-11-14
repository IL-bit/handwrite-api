import { validateTestDatabaseUrl } from '../../test/test-database-target.js';

describe('validateTestDatabaseUrl', () => {
  it.each([
    'postgresql://user:password@127.0.0.1:5432/handwrite_test',
    'postgres://user:password@localhost/handwrite_test?schema=public',
    'postgresql://user:password@[::1]:5432/handwrite_test',
  ])('accepts an explicitly allowed test target: %s', (value) => {
    expect(validateTestDatabaseUrl(value)).toBe(new URL(value).toString());
  });

  it.each([
    'postgresql://user:password@database.example.com/handwrite_test',
    'postgresql://user:password@127.0.0.1/handwrite',
    'postgresql://user:password@127.0.0.1/postgres',
    'mysql://user:password@127.0.0.1/handwrite_test',
    'not-a-url',
  ])('rejects a production-like or malformed target: %s', (value) => {
    expect(() => validateTestDatabaseUrl(value)).toThrow();
  });

  it('accepts an explicitly allowlisted remote test target', () => {
    const value = 'postgresql://user:password@test-db.example.com:5432/railway';

    expect(
      validateTestDatabaseUrl(value, {
        allowedHosts: ['test-db.example.com'],
        allowedDatabaseNames: ['railway'],
      }),
    ).toBe(new URL(value).toString());
  });

  it('still requires both the remote host and database name to be allowlisted', () => {
    const value = 'postgresql://user:password@test-db.example.com:5432/railway';

    expect(() =>
      validateTestDatabaseUrl(value, {
        allowedHosts: ['test-db.example.com'],
      }),
    ).toThrow();
    expect(() =>
      validateTestDatabaseUrl(value, {
        allowedDatabaseNames: ['railway'],
      }),
    ).toThrow();
  });
});
