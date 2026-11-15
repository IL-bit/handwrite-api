import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  CAPACITY_ESTIMATOR,
  type CapacityEstimate,
  type CapacityEstimatorPort,
} from './capacity-estimator.port.js';

const RESERVATION_TTL_MS = 60 * 60 * 1_000;
const CAPACITY_RESERVATION_LOCK_ID = 2_026_111_401;

function isConcurrentReservation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'P2002' || error.code === 'P2034')
  );
}

@Injectable()
export class CapacityService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CAPACITY_ESTIMATOR)
    private readonly estimator: CapacityEstimatorPort,
  ) {}

  async reserve(user: User, orderId: string, now = new Date()) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      select: {
        id: true,
        urgency: true,
        requestedDeadline: true,
        version: true,
      },
    });
    if (order === null) throw new NotFoundException('Order not found');
    if (order.urgency === null || order.requestedDeadline === null) {
      throw new ConflictException('ORDER_DEADLINE_REQUIRED');
    }
    const urgency = order.urgency;
    const requestedDeadline = order.requestedDeadline;
    const existing = await this.prisma.capacityReservation.findFirst({
      where: { orderId, status: 'HELD', expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    if (
      existing !== null &&
      existing.urgency === urgency &&
      existing.requestedDeadline.getTime() === requestedDeadline.getTime()
    ) {
      return {
        estimate: {
          status: 'FEASIBLE' as const,
          requestedDeadline: requestedDeadline.toISOString(),
          earliestFeasibleCompletion: existing.expectedCompletion.toISOString(),
          calculatedAt: now.toISOString(),
          sourceVersion: existing.estimatorVersion,
          estimatedDurationSeconds: existing.estimatedDurationSeconds,
          inputSnapshot: existing.inputSnapshot as Record<string, unknown>,
        },
        reservation: existing,
      };
    }
    const estimate = await this.estimator.estimate(orderId, now);
    if (estimate.status !== 'FEASIBLE') {
      if (
        estimate.status === 'REQUIRES_REVIEW' ||
        estimate.status === 'UNAVAILABLE'
      ) {
        await this.requestReview(
          orderId,
          { urgency, requestedDeadline, version: order.version },
          estimate,
          now,
        );
      }
      return { estimate, reservation: null };
    }
    if (
      estimate.estimatedDurationSeconds === null ||
      estimate.earliestFeasibleCompletion === null
    ) {
      throw new ConflictException('CAPACITY_ESTIMATE_INCOMPLETE');
    }
    let reservation;
    let reservedEstimate = estimate;
    try {
      const result = await this.prisma.$transaction(
        async (transaction) => {
          // pg_advisory_xact_lock() returns `void`; @prisma/adapter-pg cannot
          // deserialize that column type in $queryRaw (UnsupportedNativeDataType),
          // so the lock must be taken with $executeRaw like everywhere else.
          await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${CAPACITY_RESERVATION_LOCK_ID})`;
          const lockedEstimate = await this.estimator.estimate(orderId, now);
          if (
            lockedEstimate.status !== 'FEASIBLE' ||
            lockedEstimate.estimatedDurationSeconds === null ||
            lockedEstimate.earliestFeasibleCompletion === null
          ) {
            throw new CapacityChangedError(lockedEstimate);
          }
          await transaction.capacityReservation.updateMany({
            where: {
              orderId,
              status: 'HELD',
              expiresAt: { lte: now },
            },
            data: { status: 'EXPIRED' },
          });
          const current = await transaction.capacityReservation.findFirst({
            where: { orderId, status: 'HELD', expiresAt: { gt: now } },
          });
          if (
            current !== null &&
            current.urgency === urgency &&
            current.requestedDeadline.getTime() === requestedDeadline.getTime()
          ) {
            return { reservation: current, estimate: lockedEstimate };
          }
          if (current !== null) {
            await transaction.capacityReservation.update({
              where: { id: current.id },
              data: { status: 'RELEASED' },
            });
          }
          const created = await transaction.capacityReservation.create({
            data: {
              orderId,
              urgency,
              requestedDeadline,
              estimatedDurationSeconds: lockedEstimate.estimatedDurationSeconds,
              expectedCompletion: new Date(
                lockedEstimate.earliestFeasibleCompletion,
              ),
              expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS),
              estimatorVersion: lockedEstimate.sourceVersion,
              inputSnapshot:
                lockedEstimate.inputSnapshot as Prisma.InputJsonValue,
            },
          });
          await transaction.orderEvent.create({
            data: {
              orderId,
              type: 'CAPACITY_RESERVED',
              actorKind: 'SYSTEM',
              idempotencyKey: `capacity:${created.id}:held`,
              metadata: {
                reservationId: created.id,
                expiresAt: created.expiresAt.toISOString(),
              },
            },
          });
          return { reservation: created, estimate: lockedEstimate };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      reservation = result.reservation;
      reservedEstimate = result.estimate;
    } catch (error) {
      if (error instanceof CapacityChangedError) {
        if (
          error.estimate.status === 'REQUIRES_REVIEW' ||
          error.estimate.status === 'UNAVAILABLE'
        ) {
          await this.requestReview(
            orderId,
            { urgency, requestedDeadline, version: order.version },
            error.estimate,
            now,
          );
        }
        return { estimate: error.estimate, reservation: null };
      }
      if (!isConcurrentReservation(error)) throw error;
      reservation = await this.prisma.capacityReservation.findFirst({
        where: { orderId, status: 'HELD', expiresAt: { gt: now } },
        orderBy: { createdAt: 'desc' },
      });
      if (reservation === null) throw error;
    }
    return { estimate: reservedEstimate, reservation };
  }

  async approveReview(
    admin: User,
    requestId: string,
    expectedCompletion: Date,
    reason: string,
  ) {
    this.assertAdmin(admin);
    const normalizedReason = reason.trim();
    if (
      expectedCompletion.getTime() <= Date.now() ||
      normalizedReason.length < 1 ||
      normalizedReason.length > 500
    ) {
      throw new ConflictException('Capacity decision is invalid');
    }
    return this.prisma.$transaction(async (transaction) => {
      const request = await transaction.capacityReviewRequest.findUnique({
        where: { id: requestId },
      });
      if (request === null) throw new NotFoundException('Review not found');
      if (request.status === 'APPROVED') return request;
      if (request.status !== 'PENDING') {
        throw new ConflictException('Review is already resolved');
      }
      await transaction.capacityReservation.updateMany({
        where: { orderId: request.orderId, status: 'HELD' },
        data: { status: 'RELEASED' },
      });
      await transaction.capacityReservation.create({
        data: {
          orderId: request.orderId,
          urgency: request.urgency,
          requestedDeadline: request.requestedDeadline,
          estimatedDurationSeconds:
            request.estimatedDurationSeconds ?? DEFAULT_REVIEW_DURATION_SECONDS,
          expectedCompletion,
          expiresAt: new Date(Date.now() + RESERVATION_TTL_MS),
          estimatorVersion: `${request.estimatorVersion}:manual`,
          inputSnapshot: request.inputSnapshot as Prisma.InputJsonValue,
        },
      });
      await transaction.orderEvent.create({
        data: {
          orderId: request.orderId,
          type: 'CAPACITY_RESERVED',
          actorKind: 'ADMIN',
          actorUserId: admin.id,
          idempotencyKey: `capacity-review:${request.id}:approved`,
          metadata: { requestId: request.id, expectedCompletion },
        },
      });
      const updated = await transaction.capacityReviewRequest.update({
        where: { id: request.id },
        data: {
          status: 'APPROVED',
          decisionReason: normalizedReason,
          reviewedByUserId: admin.id,
          reviewedAt: new Date(),
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'CAPACITY_REVIEW_APPROVED',
          entityType: 'CapacityReviewRequest',
          entityId: request.id,
          metadata: { orderId: request.orderId, expectedCompletion },
        },
      });
      const order = await transaction.order.findUniqueOrThrow({
        where: { id: request.orderId },
        select: { userId: true },
      });
      await transaction.botNotification.upsert({
        where: { idempotencyKey: `capacity-approved:${request.id}` },
        create: {
          userId: order.userId,
          type: 'CAPACITY_REVIEW_APPROVED',
          idempotencyKey: `capacity-approved:${request.id}`,
          payload: { orderId: request.orderId },
        },
        update: {},
      });
      return updated;
    });
  }

  async resolveReview(
    admin: User,
    requestId: string,
    decision: 'ALTERNATIVE_PROPOSED' | 'REJECTED',
    alternativeDeadline?: Date,
  ) {
    this.assertAdmin(admin);
    if (
      decision === 'ALTERNATIVE_PROPOSED' &&
      (alternativeDeadline === undefined ||
        alternativeDeadline.getTime() <= Date.now())
    ) {
      throw new ConflictException('Alternative deadline is invalid');
    }
    return this.prisma.$transaction(async (transaction) => {
      const request = await transaction.capacityReviewRequest.findUnique({
        where: { id: requestId },
        include: { order: { select: { userId: true } } },
      });
      if (request === null) throw new NotFoundException('Review not found');
      if (request.status !== 'PENDING') return request;
      const updated = await transaction.capacityReviewRequest.update({
        where: { id: request.id },
        data: {
          status: decision,
          alternativeDeadline,
          decisionReason:
            decision === 'REJECTED'
              ? 'Запрошенный срок недоступен'
              : 'Предложен ближайший обычный срок',
          reviewedByUserId: admin.id,
          reviewedAt: new Date(),
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: `CAPACITY_REVIEW_${decision}`,
          entityType: 'CapacityReviewRequest',
          entityId: request.id,
          metadata: {
            orderId: request.orderId,
            alternativeDeadline: alternativeDeadline?.toISOString() ?? null,
          },
        },
      });
      await transaction.botNotification.upsert({
        where: {
          idempotencyKey: `capacity-decision:${request.id}:${decision}`,
        },
        create: {
          userId: request.order.userId,
          type: 'CAPACITY_REVIEW_DECIDED',
          idempotencyKey: `capacity-decision:${request.id}:${decision}`,
          payload: {
            orderId: request.orderId,
            decision,
            alternativeDeadline: alternativeDeadline?.toISOString() ?? null,
          },
        },
        update: {},
      });
      return updated;
    });
  }

  private async requestReview(
    orderId: string,
    order: {
      urgency: 'STANDARD' | 'EXPRESS';
      requestedDeadline: Date;
      version: number;
    },
    estimate: CapacityEstimate,
    now: Date,
  ): Promise<void> {
    const bucket = `${order.version}:${order.urgency}:${order.requestedDeadline.toISOString()}`;
    const request = await this.prisma.capacityReviewRequest.upsert({
      where: { idempotencyKey: `capacity-review:${orderId}:${bucket}` },
      create: {
        orderId,
        decisionStatus: estimate.status,
        urgency: order.urgency,
        requestedDeadline: order.requestedDeadline,
        estimatedDurationSeconds: estimate.estimatedDurationSeconds,
        estimatorVersion: estimate.sourceVersion,
        inputSnapshot: estimate.inputSnapshot as Prisma.InputJsonValue,
        idempotencyKey: `capacity-review:${orderId}:${bucket}`,
      },
      update: {},
    });
    const admin = await this.prisma.user.findFirst({
      where: { role: 'ADMIN', isBlocked: false },
      orderBy: { createdAt: 'asc' },
    });
    if (admin !== null) {
      await this.prisma.botNotification.upsert({
        where: { idempotencyKey: `capacity-review-notify:${request.id}` },
        create: {
          userId: admin.id,
          type: 'CAPACITY_REVIEW_REQUIRED',
          idempotencyKey: `capacity-review-notify:${request.id}`,
          payload: {
            requestId: request.id,
            orderId,
            requestedAt: now.toISOString(),
          },
        },
        update: {},
      });
    }
  }

  private assertAdmin(user: User): void {
    if (user.role !== 'ADMIN' || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}

const DEFAULT_REVIEW_DURATION_SECONDS = 60 * 60;

class CapacityChangedError extends Error {
  constructor(readonly estimate: CapacityEstimate) {
    super('Capacity changed while reserving');
  }
}
