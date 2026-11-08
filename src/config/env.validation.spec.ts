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
    });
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
});
