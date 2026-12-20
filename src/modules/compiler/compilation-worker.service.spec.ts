import { jest } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import type { PinoLogger } from 'nestjs-pino';
import type { EnvironmentVariables } from '../../config/app.config.js';
import type { PrismaService } from '../../database/prisma.service.js';
import {
  CompilationWorkerService,
  JOB_LEASE_MS,
  shutdownWaitMs,
  staleLeaseFilter,
} from './compilation-worker.service.js';

type Call = { model: string; method: string; args: Record<string, unknown> };

function harness(options: {
  candidate?: object | null;
  exhausted?: object[];
  loadCompilation?: () => Promise<object>;
}) {
  const calls: Call[] = [];
  const model = (name: string, extra: Record<string, unknown> = {}) =>
    new Proxy(extra, {
      get(target, method: string) {
        if (method in target) return target[method];
        return (args: Record<string, unknown>) => {
          calls.push({ model: name, method, args });
          return Promise.resolve({ count: 1 });
        };
      },
    });
  const record =
    (name: string, method: string, result: () => Promise<unknown>) =>
    (args: Record<string, unknown>) => {
      calls.push({ model: name, method, args });
      return result();
    };
  const prisma = {
    compilationJob: model('compilationJob', {
      findMany: record('compilationJob', 'findMany', () =>
        Promise.resolve(options.exhausted ?? []),
      ),
      findFirst: record('compilationJob', 'findFirst', () =>
        Promise.resolve(options.candidate ?? null),
      ),
    }),
    compilation: model('compilation', {
      findUniqueOrThrow: record(
        'compilation',
        'findUniqueOrThrow',
        options.loadCompilation ?? (() => Promise.reject(new Error('stop'))),
      ),
    }),
    registerBeforeDisconnect: jest.fn(),
    $transaction: (callback: (transaction: unknown) => Promise<unknown>) =>
      callback(prisma),
  };
  const config = {
    get: (key: string) =>
      ({
        COMPILER_WORKER_ENABLED: false,
        COMPILER_JOB_TIMEOUT_MS: 120_000,
        COMPILER_TEMP_DIRECTORY: '',
      })[key] ?? 1_000_000,
  } as unknown as ConfigService<EnvironmentVariables, true>;
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
  } as unknown as PinoLogger;
  const none = {} as never;
  const worker = new CompilationWorkerService(
    prisma as unknown as PrismaService,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    config,
    logger,
  );
  return { worker, calls, logger };
}

const candidate = {
  id: 'job-1',
  compilationId: 'compilation-1',
  status: 'PENDING',
  attempts: 0,
};

describe('CompilationWorkerService and redeploys', () => {
  it('waits for the job only as long as Railway drains the old deployment', () => {
    expect(shutdownWaitMs(undefined)).toBe(0);
    expect(shutdownWaitMs('0')).toBe(0);
    expect(shutdownWaitMs('3')).toBe(0);
    expect(shutdownWaitMs('30')).toBe(25_000);
    expect(shutdownWaitMs('600')).toBe(60_000);
  });

  it('treats a job whose heartbeat stopped as abandoned', () => {
    const staleBefore = new Date(Date.now() - JOB_LEASE_MS);
    expect(staleLeaseFilter(staleBefore)).toEqual({
      status: 'PROCESSING',
      OR: [
        { heartbeatAt: { lt: staleBefore } },
        { heartbeatAt: null, lockedAt: { lt: staleBefore } },
      ],
    });
  });

  it('hands a running job back to the queue on shutdown without spending an attempt', async () => {
    let finishLoad: (error: Error) => void = () => undefined;
    const { worker, calls } = harness({
      candidate,
      loadCompilation: () =>
        new Promise((_resolve, reject) => {
          finishLoad = reject;
        }),
    });
    const run = worker.runOnce();
    while (!calls.some((call) => call.method === 'findUniqueOrThrow')) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    await worker.drain(0);
    // The database connection goes away right after the drain.
    finishLoad(new Error('Client was disconnected'));
    await run;

    const claim = calls.find(
      (call) =>
        call.model === 'compilationJob' &&
        call.method === 'updateMany' &&
        (call.args.data as { status?: string }).status === 'PROCESSING',
    );
    const lockedAt = (claim?.args.data as { lockedAt: Date }).lockedAt;
    const release = calls.find(
      (call) =>
        call.model === 'compilationJob' &&
        call.method === 'updateMany' &&
        (call.args.data as { status?: string }).status === 'PENDING',
    );
    expect(release?.args).toEqual({
      where: { id: 'job-1', status: 'PROCESSING', lockedAt },
      data: expect.objectContaining({
        status: 'PENDING',
        attempts: { decrement: 1 },
        lockedAt: null,
        heartbeatAt: null,
        lastErrorCode: 'COMPILATION_INTERRUPTED_BY_SHUTDOWN',
      }) as unknown,
    });
    expect(calls).toContainEqual({
      model: 'compilation',
      method: 'updateMany',
      args: {
        where: { id: 'compilation-1', status: 'RUNNING' },
        data: { status: 'QUEUED' },
      },
    });
    // The interrupted run is not recorded as a failure.
    expect(
      calls.filter(
        (call) =>
          call.method === 'updateMany' &&
          ['FAILED'].includes(
            (call.args.data as { status?: string }).status ?? '',
          ),
      ),
    ).toEqual([]);
    expect(
      calls.filter(
        (call) =>
          call.method === 'updateMany' &&
          (call.args.data as { lastErrorCode?: string }).lastErrorCode ===
            'COMPILATION_TRANSIENT_ERROR',
      ),
    ).toEqual([]);
  });

  it('takes no new job once shutdown started', async () => {
    const { worker, calls } = harness({ candidate });
    await worker.drain(0);
    await worker.runOnce();
    expect(calls).toEqual([]);
  });

  it('fails a compilation together with its job once restarts used every attempt', async () => {
    const { worker, calls } = harness({
      exhausted: [{ id: 'job-9', compilationId: 'compilation-9' }],
    });
    await worker.runOnce();
    expect(calls).toContainEqual({
      model: 'compilation',
      method: 'updateMany',
      args: {
        where: {
          id: 'compilation-9',
          status: { in: ['QUEUED', 'RUNNING'] },
        },
        data: expect.objectContaining({
          status: 'FAILED',
          failureCode: 'COMPILATION_JOB_LEASE_EXHAUSTED',
        }) as unknown,
      },
    });
  });
});
