import pino from 'pino';
import { LOGGER_REDACT_PATHS } from './app.config.js';

describe('logger redaction', () => {
  it('redacts configured secret fields', () => {
    let output = '';
    const destination = {
      write(chunk: string) {
        output += chunk;
      },
    };
    const logger = pino(
      {
        redact: {
          paths: [...LOGGER_REDACT_PATHS],
          censor: '[REDACTED]',
        },
      },
      destination,
    );

    logger.info({
      password: 'top-secret-password',
      DATABASE_URL: 'postgresql://secret-database',
      req: {
        headers: {
          authorization: 'Bearer secret-token',
          cookie: 'session=secret-cookie',
        },
        body: {
          accessToken: 'secret-access-token',
        },
      },
    });

    expect(output).toContain('[REDACTED]');
    expect(output).not.toContain('top-secret-password');
    expect(output).not.toContain('secret-database');
    expect(output).not.toContain('secret-token');
    expect(output).not.toContain('secret-cookie');
    expect(output).not.toContain('secret-access-token');
  });
});
