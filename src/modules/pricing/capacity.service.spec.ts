import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { CapacityService } from './capacity.service.js';

const user = {
  id: 'user-id',
  role: UserRole.CLIENT,
  isBlocked: false,
} as never;

describe('CapacityService', () => {
  it('reuses one active reservation for the same order facts', async () => {
    const now = new Date('2026-11-14T06:00:00.000Z');
    const reservation = {
      id: 'reservation-id',
      orderId: 'order-id',
      urgency: 'EXPRESS',
      requestedDeadline: new Date('2026-11-15T10:00:00.000Z'),
      expectedCompletion: new Date('2026-11-15T09:00:00.000Z'),
      expiresAt: new Date('2026-11-14T07:00:00.000Z'),
      estimatorVersion: 'database-capacity-v1',
      estimatedDurationSeconds: 3_600,
      inputSnapshot: { pageCount: 10 },
    };
    const estimate = jest.fn();
    const service = new CapacityService(
      {
        order: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'order-id',
            urgency: 'EXPRESS',
            requestedDeadline: reservation.requestedDeadline,
            version: 3,
          }),
        },
        capacityReservation: {
          findFirst: jest.fn().mockResolvedValue(reservation),
        },
      } as never,
      { estimate } as never,
    );

    const result = await service.reserve(user, 'order-id', now);

    expect(result.reservation).toBe(reservation);
    expect(estimate).not.toHaveBeenCalled();
  });

  it('deduplicates a manual review request when automatic estimation is unavailable', async () => {
    const upsert = jest.fn().mockResolvedValue({ id: 'review-id' });
    const notification = jest.fn().mockResolvedValue({});
    const now = new Date('2026-11-14T06:00:00.000Z');
    const service = new CapacityService(
      {
        order: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'order-id',
            urgency: 'STANDARD',
            requestedDeadline: new Date('2026-11-15T10:00:00.000Z'),
            version: 5,
          }),
        },
        capacityReservation: { findFirst: jest.fn().mockResolvedValue(null) },
        capacityReviewRequest: { upsert },
        user: {
          findFirst: jest.fn().mockResolvedValue({ id: 'admin-id' }),
        },
        botNotification: { upsert: notification },
      } as never,
      {
        estimate: jest.fn().mockResolvedValue({
          status: 'UNAVAILABLE',
          requestedDeadline: null,
          earliestFeasibleCompletion: null,
          calculatedAt: now.toISOString(),
          sourceVersion: 'test-v1',
          estimatedDurationSeconds: null,
          inputSnapshot: { reason: 'maintenance' },
        }),
      } as never,
    );

    await service.reserve(user, 'order-id', now);
    await service.reserve(user, 'order-id', now);

    expect(upsert).toHaveBeenCalledTimes(2);
    const firstCall = upsert.mock.calls[0]?.[0] as {
      where: { idempotencyKey: string };
    };
    const secondCall = upsert.mock.calls[1]?.[0] as {
      where: { idempotencyKey: string };
    };
    expect(firstCall.where.idempotencyKey).toBe(
      secondCall.where.idempotencyKey,
    );
    expect(notification).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { idempotencyKey: 'capacity-review-notify:review-id' },
      }),
    );
  });

  it('rechecks capacity after acquiring the reservation lock', async () => {
    const now = new Date('2026-11-14T06:00:00.000Z');
    const deadline = new Date('2026-11-15T10:00:00.000Z');
    const estimate = {
      status: 'FEASIBLE' as const,
      requestedDeadline: deadline.toISOString(),
      earliestFeasibleCompletion: '2026-11-15T09:00:00.000Z',
      calculatedAt: now.toISOString(),
      sourceVersion: 'test-v1',
      estimatedDurationSeconds: 3_600,
      inputSnapshot: { pageCount: 10 },
    };
    const reservation = {
      id: 'reservation-id',
      orderId: 'order-id',
      urgency: 'EXPRESS',
      requestedDeadline: deadline,
      expectedCompletion: new Date(estimate.earliestFeasibleCompletion),
      expiresAt: new Date('2026-11-14T07:00:00.000Z'),
      estimatorVersion: estimate.sourceVersion,
      estimatedDurationSeconds: estimate.estimatedDurationSeconds,
      inputSnapshot: estimate.inputSnapshot,
    };
    const lock = jest.fn().mockResolvedValue(1);
    const transaction = {
      $executeRaw: lock,
      // The pg driver adapter rejects the `void` result column of
      // pg_advisory_xact_lock() when it is read through $queryRaw.
      $queryRaw: jest
        .fn()
        .mockRejectedValue(new Error('UnsupportedNativeDataType: void')),
      capacityReservation: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(reservation),
      },
      orderEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const estimator = { estimate: jest.fn().mockResolvedValue(estimate) };
    const service = new CapacityService(
      {
        order: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'order-id',
            urgency: 'EXPRESS',
            requestedDeadline: deadline,
            version: 3,
          }),
        },
        capacityReservation: { findFirst: jest.fn().mockResolvedValue(null) },
        $transaction: jest
          .fn()
          .mockImplementation((callback: (tx: unknown) => unknown) =>
            Promise.resolve(callback(transaction)),
          ),
      } as never,
      estimator as never,
    );

    const result = await service.reserve(user, 'order-id', now);

    expect(estimator.estimate).toHaveBeenCalledTimes(2);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(result.reservation).toBe(reservation);
  });
});
