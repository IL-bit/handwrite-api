import { jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import { ProductionApplicationService } from './production-application.service.js';

const admin = {
  id: 'admin-1',
  role: 'ADMIN',
  isBlocked: false,
} as unknown as User;

function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

function harness(assignment: { status: string; locked: boolean } | null) {
  const job = {
    id: 'job-1',
    orderId: 'order-1',
    status: 'PRINTING',
    version: 3,
    createdAt: new Date(1),
    order: { publicId: 'HW-1', productionJobs: [] },
    runs: [
      {
        id: 'run-1',
        plotterAssignment:
          assignment === null
            ? null
            : { id: 'assignment-1', status: assignment.status },
      },
    ],
  };
  const transaction = {
    productionJob: {
      findUnique: asyncFn(() => job),
      updateMany: asyncFn((...args: unknown[]) => ({ count: args.length })),
    },
    productionRun: { update: asyncFn((...args: unknown[]) => args) },
    plotterAssignment: {
      updateMany: asyncFn((...args: unknown[]) => ({
        count: assignment?.locked === true ? 0 : args.length,
      })),
    },
    adminAuditEvent: { create: asyncFn(() => ({})) },
  };
  const prisma = {
    productionJob: { findMany: asyncFn(() => [job]) },
    $transaction: (run: (value: typeof transaction) => Promise<unknown>) =>
      run(transaction),
  };
  return {
    transaction,
    service: new ProductionApplicationService(prisma as never),
  };
}

describe('forced clearing of production', () => {
  it('aborts the manual run and cancels a job in work', async () => {
    const { service, transaction } = harness(null);

    await expect(service.forceClear(admin, new Date())).resolves.toEqual({
      cleared: 1,
      plotting: [],
      changed: [],
    });
    expect(transaction.productionRun.update.mock.calls[0]?.[0]).toMatchObject({
      data: { status: 'ABORTED' },
    });
    expect(
      transaction.productionJob.updateMany.mock.calls[0]?.[0],
    ).toMatchObject({ data: { status: 'CANCELLED' } });
  });

  it('releases an agent assignment that was not started', async () => {
    const { service, transaction } = harness({
      status: 'ARMED',
      locked: false,
    });

    expect((await service.forceClear(admin, new Date())).cleared).toBe(1);
    expect(
      transaction.plotterAssignment.updateMany.mock.calls[0]?.[0],
    ).toMatchObject({
      where: { executionLockAt: null },
      data: { status: 'ABORTED', leaseTokenHash: null },
    });
  });

  it('never cancels a job the plotter is executing', async () => {
    const { service, transaction } = harness({
      status: 'EXECUTING',
      locked: true,
    });

    await expect(service.forceClear(admin, new Date())).resolves.toEqual({
      cleared: 0,
      plotting: ['HW-1'],
      changed: [],
    });
    expect(transaction.productionJob.updateMany).not.toHaveBeenCalled();
  });

  it('is available to administrators only', async () => {
    const { service } = harness(null);
    await expect(
      service.forceClear({ ...admin, role: 'CLIENT' }, new Date()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
