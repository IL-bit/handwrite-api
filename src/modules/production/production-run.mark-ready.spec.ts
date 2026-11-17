/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return -- in-memory Prisma double */
import { jest } from '@jest/globals';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import { ProductionRunService } from './production-run.service.js';

interface JobRow {
  id: string;
  orderId: string;
  status: string;
  version: number;
  isMandatory: boolean;
}
interface RunRow {
  id: string;
  productionJobId: string;
  status: string;
  assignmentStatus: string | null;
}
interface OperationRow {
  id: string;
  productionRunId: string;
  status: string;
}

const admin = {
  id: 'admin-1',
  role: 'ADMIN',
  isBlocked: false,
} as unknown as User;

function createDb(options: {
  jobs: JobRow[];
  runs?: RunRow[];
  operations?: OperationRow[];
  orderStatus?: string;
}) {
  const state = {
    jobs: options.jobs.map((job) => ({ ...job })),
    runs: (options.runs ?? []).map((run) => ({ ...run })),
    operations: (options.operations ?? []).map((operation) => ({
      ...operation,
    })),
    order: { id: 'order-1', status: options.orderStatus ?? 'IN_PRODUCTION' },
    outbox: new Map<string, unknown>(),
    orderEvents: [] as unknown[],
    audit: [] as unknown[],
  };
  const matchesStatus = (value: string, filter: any) =>
    filter === undefined ||
    (typeof filter === 'string'
      ? value === filter
      : filter.in !== undefined
        ? filter.in.includes(value)
        : filter.not !== undefined
          ? value !== filter.not
          : true);
  const transaction = {
    productionJob: {
      findUnique: async ({ where }: any) =>
        state.jobs.find((job) => job.id === where.id) ?? null,
      count: async ({ where }: any) =>
        state.jobs.filter(
          (job) =>
            job.orderId === where.orderId &&
            job.isMandatory === where.isMandatory &&
            matchesStatus(job.status, where.status),
        ).length,
      updateMany: async ({ where, data }: any) => {
        const job = state.jobs.find(
          (candidate) =>
            candidate.id === where.id &&
            candidate.status === where.status &&
            (where.version === undefined ||
              candidate.version === where.version),
        );
        if (job === undefined) return { count: 0 };
        job.status = data.status;
        job.version += 1;
        return { count: 1 };
      },
    },
    productionRun: {
      findFirst: async ({ where }: any) => {
        const run = state.runs.find(
          (candidate) =>
            candidate.productionJobId === where.productionJobId &&
            matchesStatus(candidate.status, where.status),
        );
        if (run === undefined) return null;
        return {
          ...run,
          operations: state.operations.filter(
            (operation) => operation.productionRunId === run.id,
          ),
          plotterAssignment:
            run.assignmentStatus === null
              ? null
              : { status: run.assignmentStatus },
        };
      },
      updateMany: async ({ where, data }: any) => {
        const run = state.runs.find(
          (candidate) =>
            candidate.id === where.id && candidate.status === where.status,
        );
        if (run === undefined) return { count: 0 };
        run.status = data.status;
        return { count: 1 };
      },
    },
    productionOperation: {
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const operation of state.operations) {
          if (
            operation.productionRunId === where.productionRunId &&
            matchesStatus(operation.status, where.status)
          ) {
            operation.status = data.status;
            count += 1;
          }
        }
        return { count };
      },
    },
    order: {
      updateMany: async ({ where, data }: any) => {
        if (
          state.order.id !== where.id ||
          state.order.status !== where.status
        ) {
          return { count: 0 };
        }
        state.order.status = data.status;
        return { count: 1 };
      },
    },
    outboxMessage: {
      upsert: async ({ where, create }: any) => {
        if (!state.outbox.has(where.idempotencyKey)) {
          state.outbox.set(where.idempotencyKey, create);
        }
        return state.outbox.get(where.idempotencyKey);
      },
    },
    orderEvent: {
      create: async ({ data }: any) => {
        state.orderEvents.push(data);
        return data;
      },
    },
    adminAuditEvent: {
      create: async ({ data }: any) => {
        state.audit.push(data);
        return data;
      },
    },
  };
  const prisma = {
    $transaction: jest.fn(async (callback: any) => callback(transaction)),
  };
  const service = new ProductionRunService(prisma as any, {} as any);
  return { service, state };
}

const printingJob: JobRow = {
  id: 'job-1',
  orderId: 'order-1',
  status: 'PRINTING',
  version: 3,
  isMandatory: true,
};
const runningRun: RunRow = {
  id: 'run-1',
  productionJobId: 'job-1',
  status: 'RUNNING',
  assignmentStatus: null,
};

describe('ProductionRunService.markJobReady («✅ Готово»)', () => {
  it('closes all operations, the run and the job and hands the order to delivery', async () => {
    const { service, state } = createDb({
      jobs: [printingJob],
      runs: [runningRun],
      operations: [
        { id: 'op-1', productionRunId: 'run-1', status: 'COMPLETED' },
        { id: 'op-2', productionRunId: 'run-1', status: 'RUNNING' },
        { id: 'op-3', productionRunId: 'run-1', status: 'PENDING' },
      ],
    });

    const result = await service.markJobReady(admin, 'job-1', 3);

    expect(result).toEqual({
      orderId: 'order-1',
      changed: true,
      remainingMandatoryJobs: 0,
    });
    expect(state.operations.map((operation) => operation.status)).toEqual([
      'COMPLETED',
      'COMPLETED',
      'COMPLETED',
    ]);
    expect(state.runs[0]?.status).toBe('COMPLETED');
    expect(state.jobs[0]?.status).toBe('FINISHED');
    expect(state.order.status).toBe('READY');
    expect([...state.outbox.keys()]).toEqual(['outbox:delivery:order-1:ready']);
    expect(state.orderEvents).toHaveLength(1);
    expect(state.audit).toEqual([
      expect.objectContaining({ action: 'MARK_PRODUCTION_READY' }),
    ]);
  });

  it('refuses a job that was not put in work yet', async () => {
    const { service, state } = createDb({
      jobs: [{ ...printingJob, status: 'READY_TO_PRINT' }],
      orderStatus: 'QUEUED',
    });

    await expect(service.markJobReady(admin, 'job-1', 3)).rejects.toThrow(
      new ConflictException('Production job must be in work first'),
    );
    expect(state.jobs[0]?.status).toBe('READY_TO_PRINT');
    expect(state.order.status).toBe('QUEUED');
    expect(state.outbox.size).toBe(0);
  });

  it('is idempotent on a repeated click', async () => {
    const { service, state } = createDb({
      jobs: [printingJob],
      runs: [runningRun],
      operations: [{ id: 'op-1', productionRunId: 'run-1', status: 'READY' }],
    });
    await service.markJobReady(admin, 'job-1', 3);

    const again = await service.markJobReady(admin, 'job-1', 3);

    expect(again).toEqual({
      orderId: 'order-1',
      changed: false,
      remainingMandatoryJobs: 0,
    });
    expect(state.outbox.size).toBe(1);
    expect(state.orderEvents).toHaveLength(1);
  });

  it('keeps the order in production while another mandatory job is open', async () => {
    const { service, state } = createDb({
      jobs: [
        printingJob,
        { ...printingJob, id: 'job-2', status: 'READY_TO_PRINT' },
      ],
      runs: [runningRun],
    });

    const result = await service.markJobReady(admin, 'job-1', 3);

    expect(result.remainingMandatoryJobs).toBe(1);
    expect(state.jobs[0]?.status).toBe('FINISHED');
    expect(state.order.status).toBe('IN_PRODUCTION');
    expect(state.outbox.size).toBe(0);
  });

  it('refuses while the plotter agent holds the run', async () => {
    const { service, state } = createDb({
      jobs: [printingJob],
      runs: [{ ...runningRun, assignmentStatus: 'EXECUTING' }],
    });

    await expect(service.markJobReady(admin, 'job-1', 3)).rejects.toThrow(
      new ConflictException('Plotter agent is printing this job'),
    );
    expect(state.jobs[0]?.status).toBe('PRINTING');
  });

  it('allows a run whose agent assignment already ended', async () => {
    const { service, state } = createDb({
      jobs: [printingJob],
      runs: [{ ...runningRun, assignmentStatus: 'COMPLETED' }],
    });

    await service.markJobReady(admin, 'job-1', 3);

    expect(state.jobs[0]?.status).toBe('FINISHED');
  });

  it('refuses a stale screen (version mismatch)', async () => {
    const { service, state } = createDb({
      jobs: [printingJob],
      runs: [runningRun],
    });

    await expect(service.markJobReady(admin, 'job-1', 2)).rejects.toThrow(
      new ConflictException('Production job was changed'),
    );
    expect(state.jobs[0]?.status).toBe('PRINTING');
  });

  it('refuses a run with a failed operation', async () => {
    const { service } = createDb({
      jobs: [printingJob],
      runs: [runningRun],
      operations: [{ id: 'op-1', productionRunId: 'run-1', status: 'FAILED' }],
    });

    await expect(service.markJobReady(admin, 'job-1', 3)).rejects.toThrow(
      new ConflictException('Production run has a failed operation'),
    );
  });

  it('is admin-only', async () => {
    const { service } = createDb({ jobs: [printingJob], runs: [runningRun] });
    const client = { ...admin, role: 'CLIENT' } as unknown as User;

    await expect(service.markJobReady(client, 'job-1', 3)).rejects.toThrow(
      ForbiddenException,
    );
  });
});
