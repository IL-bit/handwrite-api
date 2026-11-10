import { compareQueueCandidates } from './production-queue.service.js';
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
