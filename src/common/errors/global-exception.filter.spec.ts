import type { ArgumentsHost } from '@nestjs/common';
import { jest } from '@jest/globals';
import type { PinoLogger } from 'nestjs-pino';
import { GlobalExceptionFilter } from './global-exception.filter.js';

describe('GlobalExceptionFilter', () => {
  it('does not expose an unknown error', () => {
    const logger = {
      setContext: jest.fn(),
      error: jest.fn(),
    } as unknown as PinoLogger;
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({
          id: 'request-id',
          originalUrl: '/failure',
        }),
        getResponse: () => ({ status }),
      }),
    } as unknown as ArgumentsHost;
    const filter = new GlobalExceptionFilter(logger);
    const internalError = new Error('database password leaked');

    filter.catch(internalError, host);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal server error',
        details: [],
        path: '/failure',
        requestId: 'request-id',
      }),
    );
    expect(JSON.stringify(json.mock.calls)).not.toContain(
      'database password leaked',
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        err: internalError,
        requestId: 'request-id',
      }),
      'Unhandled request error',
    );
  });
});
