import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  OrderStatus,
  ProductionJobKind,
  ProductionJobStatus,
  ProductionServiceClass,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';

function isConcurrentWrite(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'P2002' || error.code === 'P2034')
  );
}

@Injectable()
export class ProductionApplicationService {
  constructor(private readonly prisma: PrismaService) {}

  async ensureInitialForPaidOrder(orderId: string) {
    const idempotencyKey = `initial:${orderId}`;
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const existing = await transaction.productionJob.findUnique({
            where: { idempotencyKey },
          });
          if (existing !== null) return existing;
          const order = await transaction.order.findUnique({
            where: { id: orderId },
            include: { selectedMediaType: { select: { kind: true } } },
          });
          if (order === null) throw new NotFoundException('Order not found');
          if (order.productionHoldReason === 'HANDWRITING_NOT_READY') {
            throw new ConflictException({
              code: 'HANDWRITING_NOT_READY',
              message: 'Verified handwriting asset is required for production',
            });
          }
          if (order.status !== OrderStatus.PAID || order.paymentHold) {
            throw new ConflictException('Paid order without hold is required');
          }
          const job = await transaction.productionJob.create({
            data: {
              orderId,
              requestedDeadline: order.requestedDeadline,
              serviceClass:
                order.urgency === 'EXPRESS'
                  ? ProductionServiceClass.EXPRESS
                  : ProductionServiceClass.STANDARD,
              paymentHold: false,
              mediaAvailable:
                order.selectedMediaType?.kind !== 'CLIENT_NOTEBOOK',
              mediaHoldReason:
                order.selectedMediaType?.kind === 'CLIENT_NOTEBOOK'
                  ? 'CLIENT_NOTEBOOK_INTAKE_REQUIRED'
                  : null,
              idempotencyKey,
            },
          });
          if (order.selectedMediaType?.kind === 'CLIENT_NOTEBOOK') {
            await transaction.outboxMessage.create({
              data: {
                eventType: 'delivery.notebook-intake-required.v1',
                aggregateType: 'Order',
                aggregateId: order.id,
                idempotencyKey: `outbox:delivery:notebook-intake:${order.id}`,
                payload: { orderId: order.id },
              },
            });
          }
          await transaction.order.update({
            where: { id: orderId },
            data: { status: OrderStatus.QUEUED, version: { increment: 1 } },
          });
          await transaction.orderEvent.create({
            data: {
              orderId,
              type: 'PRODUCTION_JOB_QUEUED',
              actorKind: 'SYSTEM',
              idempotencyKey: `production:${job.id}:queued`,
              metadata: { productionJobId: job.id },
            },
          });
          // Triggers automatic compilation and the admin notification.
          await transaction.outboxMessage.create({
            data: {
              eventType: 'production.job-queued.v1',
              aggregateType: 'ProductionJob',
              aggregateId: job.id,
              idempotencyKey: `outbox:production:job-queued:${job.id}`,
              payload: { orderId, productionJobId: job.id },
            },
          });
          return job;
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          maxWait: 15_000,
          timeout: 30_000,
        },
      );
    } catch (error) {
      if (isConcurrentWrite(error)) {
        const existing = await this.prisma.productionJob.findUnique({
          where: { idempotencyKey },
        });
        if (existing !== null) return existing;
      }
      throw error;
    }
  }

  async setManualRank(
    admin: User,
    jobId: string,
    expectedVersion: number,
    rank: number | null,
    reason: string,
  ) {
    this.assertAdmin(admin);
    const normalizedReason = reason.trim();
    if (
      (rank !== null && (!Number.isSafeInteger(rank) || rank < 1)) ||
      normalizedReason.length === 0 ||
      normalizedReason.length > 500
    ) {
      throw new ConflictException('Valid rank and reason are required');
    }
    return this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.productionJob.updateMany({
        where: {
          id: jobId,
          version: expectedVersion,
          status: {
            in: [
              ProductionJobStatus.QUEUED,
              ProductionJobStatus.COMPILING,
              ProductionJobStatus.READY_TO_PRINT,
            ],
          },
        },
        data: {
          manualRank: rank,
          manualRankReason: normalizedReason,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Production job was changed');
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'SET_PRODUCTION_MANUAL_RANK',
          entityType: 'ProductionJob',
          entityId: jobId,
          metadata: { rank, reason: normalizedReason },
        },
      });
      return transaction.productionJob.findUniqueOrThrow({
        where: { id: jobId },
      });
    });
  }

  async createReprint(
    admin: User,
    sourceJobId: string,
    input: {
      kind: 'REPRINT_PAGE' | 'REPRINT_FULL';
      pageNumber?: number;
      reason: string;
      idempotencyKey: string;
    },
  ) {
    this.assertAdmin(admin);
    const reason = input.reason.trim();
    if (
      reason.length === 0 ||
      reason.length > 500 ||
      input.idempotencyKey.length === 0 ||
      input.idempotencyKey.length > 191 ||
      (input.kind === 'REPRINT_PAGE' &&
        (!Number.isSafeInteger(input.pageNumber) ||
          (input.pageNumber ?? 0) < 1))
    ) {
      throw new ConflictException(
        'Valid reprint scope and reason are required',
      );
    }
    return this.prisma.$transaction(async (transaction) => {
      const existing = await transaction.productionJob.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existing !== null) return existing;
      const source = await transaction.productionJob.findUnique({
        where: { id: sourceJobId },
      });
      if (
        source === null ||
        source.compilationId === null ||
        source.plotterProfileId === null
      ) {
        throw new ConflictException(
          'Prepared source production job is required',
        );
      }
      const job = await transaction.productionJob.create({
        data: {
          orderId: source.orderId,
          kind:
            input.kind === 'REPRINT_PAGE'
              ? ProductionJobKind.REPRINT_PAGE
              : ProductionJobKind.REPRINT_FULL,
          serviceClass: source.serviceClass,
          requestedDeadline: source.requestedDeadline,
          reprintPageNumber:
            input.kind === 'REPRINT_PAGE' ? input.pageNumber : null,
          reprintReason: reason,
          idempotencyKey: input.idempotencyKey,
        },
      });
      if (source.status === ProductionJobStatus.FAILED && source.isMandatory) {
        await transaction.productionJob.update({
          where: { id: source.id },
          data: { isMandatory: false, version: { increment: 1 } },
        });
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'CREATE_PRODUCTION_REPRINT',
          entityType: 'ProductionJob',
          entityId: job.id,
          metadata: {
            sourceJobId,
            kind: input.kind,
            pageNumber: input.pageNumber,
            reason,
          },
        },
      });
      return job;
    });
  }

  async cancel(admin: User, jobId: string, expectedVersion: number) {
    this.assertAdmin(admin);
    const cancelledAt = new Date();
    const cancelled = await this.prisma.productionJob.updateMany({
      where: {
        id: jobId,
        version: expectedVersion,
        status: {
          in: [
            ProductionJobStatus.QUEUED,
            ProductionJobStatus.COMPILING,
            ProductionJobStatus.READY_TO_PRINT,
          ],
        },
      },
      data: {
        status: ProductionJobStatus.CANCELLED,
        cancelledAt,
        version: { increment: 1 },
      },
    });
    if (cancelled.count !== 1) {
      throw new ConflictException('Production job cannot be cancelled');
    }
  }

  /**
   * Returns a job that failed during NC generation (no production run was
   * ever started) to QUEUED so the administrator can generate NC again.
   * Jobs that failed while printing keep the reprint flow.
   */
  async retryFailedGeneration(admin: User, jobId: string) {
    this.assertAdmin(admin);
    return this.prisma.$transaction(async (transaction) => {
      const job = await transaction.productionJob.findUnique({
        where: { id: jobId },
        include: { _count: { select: { runs: true, artifacts: true } } },
      });
      if (job === null) throw new NotFoundException('Production job not found');
      if (
        job.status !== ProductionJobStatus.FAILED ||
        job._count.runs > 0 ||
        job._count.artifacts > 0
      ) {
        throw new ConflictException(
          'Only a job that failed during NC generation can be retried',
        );
      }
      const updated = await transaction.productionJob.updateMany({
        where: {
          id: job.id,
          status: ProductionJobStatus.FAILED,
          version: job.version,
        },
        data: {
          status: ProductionJobStatus.QUEUED,
          failureCode: null,
          failureReason: null,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Production job was changed');
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'RETRY_PRODUCTION_NC_GENERATION',
          entityType: 'ProductionJob',
          entityId: job.id,
          metadata: { previousFailureCode: job.failureCode },
        },
      });
      return transaction.productionJob.findUniqueOrThrow({
        where: { id: job.id },
      });
    });
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
