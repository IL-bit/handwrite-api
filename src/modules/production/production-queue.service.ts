import { Injectable } from '@nestjs/common';
import {
  OrderStatus,
  ProductionJobStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { QueueCandidate } from './production.types.js';

const AGING_BUCKET_MS = 24 * 60 * 60 * 1000;
const DEADLINE_RISK_WINDOW_MS = 6 * 60 * 60 * 1000;

function queueKey(candidate: QueueCandidate, now: Date): number[] {
  const durationMs = (candidate.estimatedDurationSeconds ?? 0) * 1000;
  const slack =
    candidate.requestedDeadline === null
      ? Number.POSITIVE_INFINITY
      : candidate.requestedDeadline.getTime() - now.getTime() - durationMs;
  const riskClass =
    slack === Number.POSITIVE_INFINITY
      ? 33
      : slack <= 0
        ? 0
        : slack <= DEADLINE_RISK_WINDOW_MS
          ? 1
          : Math.min(
              32,
              2 +
                Math.floor((slack - DEADLINE_RISK_WINDOW_MS) / AGING_BUCKET_MS),
            );
  const aging = Math.floor(
    Math.max(0, now.getTime() - candidate.queuedAt.getTime()) / AGING_BUCKET_MS,
  );
  return [
    candidate.manualRank === null ? 1 : 0,
    candidate.manualRank ?? Number.MAX_SAFE_INTEGER,
    riskClass,
    riskClass <= 1 ? slack : 0,
    candidate.serviceClass === 'EXPRESS' ? 0 : 1,
    -aging,
    candidate.estimatedDurationSeconds ?? Number.MAX_SAFE_INTEGER,
    candidate.queuedAt.getTime(),
  ];
}

export function compareQueueCandidates(
  left: QueueCandidate,
  right: QueueCandidate,
  now: Date,
): number {
  const leftKey = queueKey(left, now);
  const rightKey = queueKey(right, now);
  for (let index = 0; index < leftKey.length; index += 1) {
    const difference = (leftKey[index] ?? 0) - (rightKey[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return left.publicId.localeCompare(right.publicId);
}

/** A failed job that a later job of the same order (retry/reprint) replaced. */
export function isSupersededJob(
  job: { id: string; createdAt: Date },
  orderJobs: ReadonlyArray<{
    id: string;
    status: ProductionJobStatus;
    createdAt: Date;
  }>,
): boolean {
  return orderJobs.some(
    (other) =>
      other.id !== job.id &&
      other.createdAt > job.createdAt &&
      other.status !== ProductionJobStatus.FAILED &&
      other.status !== ProductionJobStatus.CANCELLED,
  );
}

@Injectable()
export class ProductionQueueService {
  constructor(private readonly prisma: PrismaService) {}

  async list(now = new Date()) {
    const jobs = await this.prisma.productionJob.findMany({
      where: {
        status: {
          in: [
            ProductionJobStatus.QUEUED,
            ProductionJobStatus.COMPILING,
            ProductionJobStatus.READY_TO_PRINT,
          ],
        },
        paymentHold: false,
        order: { paymentHold: false },
      },
      include: { order: { select: { publicId: true } } },
    });
    return jobs
      .sort((left, right) => compareQueueCandidates(left, right, now))
      .map((job, index) => ({
        ...job,
        position: index + 1,
        orderPublicId: job.order.publicId,
        waitingSeconds: Math.floor(
          (now.getTime() - job.queuedAt.getTime()) / 1000,
        ),
        slackSeconds:
          job.requestedDeadline === null
            ? null
            : Math.floor(
                (job.requestedDeadline.getTime() -
                  now.getTime() -
                  (job.estimatedDurationSeconds ?? 0) * 1000) /
                  1000,
              ),
        deadlineRisk:
          job.requestedDeadline === null
            ? 'NO_DEADLINE'
            : job.requestedDeadline.getTime() -
                  now.getTime() -
                  (job.estimatedDurationSeconds ?? 0) * 1000 <=
                0
              ? 'OVERDUE'
              : job.requestedDeadline.getTime() -
                    now.getTime() -
                    (job.estimatedDurationSeconds ?? 0) * 1000 <=
                  DEADLINE_RISK_WINDOW_MS
                ? 'AT_RISK'
                : 'SCHEDULED',
      }));
  }

  /**
   * Jobs that left the queue because NC generation or printing failed and
   * were not superseded by a later job of the same order (retry/reprint).
   * The queue itself never shows FAILED, so without this list such orders
   * silently disappear from the admin's «Производство» screen.
   */
  async listAttention(limit = 20) {
    const failed = await this.prisma.productionJob.findMany({
      where: {
        status: ProductionJobStatus.FAILED,
        order: {
          status: { notIn: [OrderStatus.CANCELLED, OrderStatus.COMPLETED] },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: limit * 2,
      include: {
        order: {
          select: {
            publicId: true,
            productionJobs: {
              select: { id: true, status: true, createdAt: true },
            },
          },
        },
      },
    });
    return failed
      .filter((job) => !isSupersededJob(job, job.order.productionJobs))
      .slice(0, limit)
      .map(({ order, ...job }) => ({ ...job, orderPublicId: order.publicId }));
  }

  /**
   * Cleared jobs of paid orders that still wait for production: the way
   * back after a forced clearing.
   */
  async listCleared(limit = 20) {
    const cleared = await this.prisma.productionJob.findMany({
      where: {
        status: ProductionJobStatus.CANCELLED,
        isMandatory: true,
        order: {
          status: { in: [OrderStatus.QUEUED, OrderStatus.IN_PRODUCTION] },
        },
      },
      orderBy: { cancelledAt: 'desc' },
      take: limit * 2,
      include: {
        order: {
          select: {
            publicId: true,
            productionJobs: {
              select: { id: true, status: true, createdAt: true },
            },
          },
        },
      },
    });
    return cleared
      .filter((job) => !isSupersededJob(job, job.order.productionJobs))
      .slice(0, limit)
      .map(({ order, ...job }) => ({ ...job, orderPublicId: order.publicId }));
  }

  /**
   * Fully paid orders that have no initial production job yet: either the
   * production worker has not picked them up (or keeps failing on them),
   * or they wait for the customer's handwriting to be verified.
   */
  async listPaidWithoutJob(limit = 20) {
    return this.prisma.order.findMany({
      where: {
        status: {
          in: [OrderStatus.PAID, OrderStatus.WAITING_FOR_HANDWRITING],
        },
        productionJobs: { none: { kind: 'INITIAL' } },
      },
      orderBy: { updatedAt: 'asc' },
      take: limit,
      select: {
        id: true,
        publicId: true,
        status: true,
        paymentHold: true,
        productionHoldReason: true,
        updatedAt: true,
      },
    });
  }
}
