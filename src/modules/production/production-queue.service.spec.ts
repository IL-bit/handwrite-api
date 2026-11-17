/* eslint-disable @typescript-eslint/require-await -- async mocks mirror Prisma */
import { jest } from '@jest/globals';
import {
  compareQueueCandidates,
  ProductionQueueService,
} from './production-queue.service.js';
import type { QueueCandidate } from './production.types.js';

function candidate(
  id: string,
  overrides: Partial<QueueCandidate> = {},
): QueueCandidate {
  return {
    id,
    publicId: id,
    manualRank: null,
    requestedDeadline: null,
    serviceClass: 'STANDARD',
    estimatedDurationSeconds: 600,
    queuedAt: new Date('2026-11-10T00:00:00Z'),
    ...overrides,
  };
}

describe('production queue ordering', () => {
  const now = new Date('2026-11-10T12:00:00Z');

  it('prioritizes manual rank, deadline risk, service class and stable id', () => {
    const jobs = [
      candidate('standard'),
      candidate('express', { serviceClass: 'EXPRESS' }),
      candidate('overdue', {
        requestedDeadline: new Date('2026-11-10T11:00:00Z'),
      }),
      candidate('manual', { manualRank: 1 }),
    ].sort((left, right) => compareQueueCandidates(left, right, now));
    expect(jobs.map((job) => job.id)).toEqual([
      'manual',
      'overdue',
      'express',
      'standard',
    ]);
  });

  it('improves aging priority without using price or complexity', () => {
    const old = candidate('old', {
      queuedAt: new Date('2026-11-01T00:00:00Z'),
    });
    const fresh = candidate('fresh', {
      queuedAt: new Date('2026-11-10T11:00:00Z'),
    });
    expect(compareQueueCandidates(old, fresh, now)).toBeLessThan(0);
    expect(compareQueueCandidates(old, fresh, now)).toBe(
      -compareQueueCandidates(fresh, old, now),
    );
  });

  it('is transitive for a fixed clock', () => {
    const jobs = Array.from({ length: 20 }, (_, index) =>
      candidate(`job-${String(index).padStart(2, '0')}`, {
        serviceClass: index % 3 === 0 ? 'EXPRESS' : 'STANDARD',
        queuedAt: new Date(now.getTime() - index * 3_600_000),
        requestedDeadline:
          index % 4 === 0 ? null : new Date(now.getTime() + index * 7_200_000),
      }),
    ).sort((left, right) => compareQueueCandidates(left, right, now));
    for (let index = 0; index < jobs.length - 2; index += 1) {
      expect(
        compareQueueCandidates(jobs[index]!, jobs[index + 1]!, now),
      ).toBeLessThanOrEqual(0);
      expect(
        compareQueueCandidates(jobs[index]!, jobs[index + 2]!, now),
      ).toBeLessThanOrEqual(0);
    }
  });
});

describe('production queue attention lists', () => {
  const at = (iso: string) => new Date(iso);

  it('lists failed jobs that were not superseded by a later retry or reprint', async () => {
    const findMany = jest.fn(async () => [
      {
        id: 'failed-alone',
        status: 'FAILED',
        failureCode: 'WORKSPACE_OUT_OF_BOUNDS',
        createdAt: at('2026-11-17T10:00:00Z'),
        order: {
          publicId: 'order-a',
          productionJobs: [
            {
              id: 'failed-alone',
              status: 'FAILED',
              createdAt: at('2026-11-17T10:00:00Z'),
            },
          ],
        },
      },
      {
        id: 'failed-reprinted',
        status: 'FAILED',
        failureCode: 'PEN_JAM',
        createdAt: at('2026-11-17T09:00:00Z'),
        order: {
          publicId: 'order-b',
          productionJobs: [
            {
              id: 'failed-reprinted',
              status: 'FAILED',
              createdAt: at('2026-11-17T09:00:00Z'),
            },
            {
              id: 'reprint',
              status: 'QUEUED',
              createdAt: at('2026-11-17T11:00:00Z'),
            },
          ],
        },
      },
    ]);
    const service = new ProductionQueueService({
      productionJob: { findMany },
    } as never);

    const attention = await service.listAttention();

    expect(attention.map((job) => job.id)).toEqual(['failed-alone']);
    expect(attention[0]).toMatchObject({
      orderPublicId: 'order-a',
      failureCode: 'WORKSPACE_OUT_OF_BOUNDS',
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });

  it('lists paid orders that have no initial production job', async () => {
    const findMany = jest.fn(async () => []);
    const service = new ProductionQueueService({
      order: { findMany },
    } as never);

    await service.listPaidWithoutJob();

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { in: ['PAID', 'WAITING_FOR_HANDWRITING'] },
          productionJobs: { none: { kind: 'INITIAL' } },
        },
      }),
    );
  });
});
