import { describeWorkerError, WorkerFailureThrottle } from './worker-error.js';

describe('describeWorkerError', () => {
  it('keeps the error class, message and Prisma code', () => {
    const error = Object.assign(new Error('The table `x` does not exist'), {
      code: 'P2021',
    });

    expect(describeWorkerError(error)).toEqual({
      errorName: 'Error',
      errorMessage: 'The table `x` does not exist',
      prismaCode: 'P2021',
    });
  });

  it('masks connection strings with credentials', () => {
    const { errorMessage } = describeWorkerError(
      new Error(
        "Can't reach database at postgresql://user:secret@db.internal:5432/app",
      ),
    );

    expect(errorMessage).toContain('[REDACTED_URL]');
    expect(errorMessage).not.toContain('secret');
  });

  it('describes non-error values', () => {
    expect(describeWorkerError('boom')).toEqual({
      errorName: 'string',
      errorMessage: 'boom',
    });
  });
});

describe('WorkerFailureThrottle', () => {
  it('logs the first failure, suppresses repeats and reports them later', () => {
    const throttle = new WorkerFailureThrottle(60_000);

    expect(throttle.shouldLog('same', 0)).toBe(0);
    expect(throttle.shouldLog('same', 2_000)).toBeNull();
    expect(throttle.shouldLog('same', 4_000)).toBeNull();
    expect(throttle.shouldLog('same', 60_000)).toBe(2);
  });

  it('logs a different message immediately', () => {
    const throttle = new WorkerFailureThrottle(60_000);

    throttle.shouldLog('first', 0);
    expect(throttle.shouldLog('second', 1_000)).toBe(0);
  });
});
