import { createHash } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  OrderStatus,
  PlotterAssignmentStatus,
  ProductionArtifactKind,
  ProductionJobStatus,
  ProductionOperationStatus,
  ProductionRunStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import type { OperatorChecklist } from './production.types.js';

/** Agent assignment states in which the plotter no longer holds the run. */
const TERMINAL_ASSIGNMENT_STATUSES: ReadonlySet<PlotterAssignmentStatus> =
  new Set<PlotterAssignmentStatus>([
    PlotterAssignmentStatus.COMPLETED,
    PlotterAssignmentStatus.FAILED,
    PlotterAssignmentStatus.ABORTED,
  ]);

export interface MarkJobReadyResult {
  orderId: string;
  /** false when the job was already finished (repeated click). */
  changed: boolean;
  /** Mandatory jobs of the order still not finished; 0 → order went to delivery. */
  remainingMandatoryJobs: number;
}

function checklistComplete(checklist: OperatorChecklist): boolean {
  return Object.values(checklist).every((value) => value === true);
}

function isConcurrentWrite(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'P2002' || error.code === 'P2034')
  );
}

@Injectable()
export class ProductionRunService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  async start(admin: User, jobId: string, checklist: OperatorChecklist) {
    this.assertAdmin(admin);
    if (!checklistComplete(checklist)) {
      throw new ConflictException('Complete operator checklist is required');
    }
    await this.assertArtifactsIntact(jobId);
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const existing = await transaction.productionRun.findFirst({
            where: {
              productionJobId: jobId,
              status: {
                in: [
                  ProductionRunStatus.READY,
                  ProductionRunStatus.RUNNING,
                  ProductionRunStatus.PAUSED,
                ],
              },
            },
            include: { operations: { orderBy: { sequenceNumber: 'asc' } } },
          });
          if (existing !== null) return existing;
          const job = await transaction.productionJob.findUnique({
            where: { id: jobId },
            include: {
              order: { select: { paymentHold: true } },
              artifacts: {
                where: { kind: ProductionArtifactKind.NC },
                orderBy: [{ pageNumber: 'asc' }, { storageKey: 'asc' }],
              },
            },
          });
          if (
            job === null ||
            job.status !== ProductionJobStatus.READY_TO_PRINT ||
            job.plotterProfileChecksum === null ||
            job.order.paymentHold ||
            job.artifacts.length === 0 ||
            !job.mediaAvailable
          ) {
            throw new ConflictException('Validated NC artifacts are required');
          }
          const previousAttempts = await transaction.productionRun.count({
            where: { productionJobId: job.id },
          });
          const run = await transaction.productionRun.create({
            data: {
              productionJobId: job.id,
              attemptNumber: previousAttempts + 1,
              status: ProductionRunStatus.RUNNING,
              checklistSnapshot: checklist as unknown as Prisma.InputJsonValue,
              plotterProfileChecksum: job.plotterProfileChecksum,
              startedByUserId: admin.id,
              operations: {
                create: job.artifacts.map((artifact, index) => {
                  if (
                    artifact.pageNumber === null ||
                    artifact.toolId === null
                  ) {
                    throw new ConflictException('Invalid NC artifact metadata');
                  }
                  return {
                    sequenceNumber: index + 1,
                    pageNumber: artifact.pageNumber,
                    toolId: artifact.toolId,
                    ncArtifactId: artifact.id,
                    status:
                      index === 0
                        ? ProductionOperationStatus.READY
                        : ProductionOperationStatus.PENDING,
                  };
                }),
              },
            },
            include: { operations: { orderBy: { sequenceNumber: 'asc' } } },
          });
          const started = await transaction.productionJob.updateMany({
            where: {
              id: job.id,
              status: ProductionJobStatus.READY_TO_PRINT,
              version: job.version,
            },
            data: {
              status: ProductionJobStatus.PRINTING,
              startedAt: new Date(),
              version: { increment: 1 },
            },
          });
          if (started.count !== 1) {
            throw new ConflictException('Production job was changed');
          }
          await transaction.order.updateMany({
            where: { id: job.orderId, status: OrderStatus.QUEUED },
            data: {
              status: OrderStatus.IN_PRODUCTION,
              version: { increment: 1 },
            },
          });
          await transaction.adminAuditEvent.create({
            data: {
              actorUserId: admin.id,
              action: 'START_PRODUCTION_RUN',
              entityType: 'ProductionRun',
              entityId: run.id,
              metadata: {
                productionJobId: job.id,
                profileChecksum: job.plotterProfileChecksum,
                checklist,
              } as unknown as Prisma.InputJsonValue,
            },
          });
          return run;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (isConcurrentWrite(error)) {
        const existing = await this.prisma.productionRun.findFirst({
          where: {
            productionJobId: jobId,
            status: {
              in: [
                ProductionRunStatus.READY,
                ProductionRunStatus.RUNNING,
                ProductionRunStatus.PAUSED,
              ],
            },
          },
          include: { operations: { orderBy: { sequenceNumber: 'asc' } } },
        });
        if (existing !== null) return existing;
      }
      throw error;
    }
  }

  async startOperation(admin: User, operationId: string) {
    this.assertAdmin(admin);
    const operation = await this.prisma.productionOperation.findUnique({
      where: { id: operationId },
      include: { productionRun: { select: { status: true } } },
    });
    if (operation === null) throw new NotFoundException('Operation not found');
    if (operation.productionRun.status !== ProductionRunStatus.RUNNING) {
      throw new ConflictException('Running production run is required');
    }
    if (operation.status === ProductionOperationStatus.RUNNING) return;
    const previousIncomplete = await this.prisma.productionOperation.count({
      where: {
        productionRunId: operation.productionRunId,
        sequenceNumber: { lt: operation.sequenceNumber },
        status: { not: ProductionOperationStatus.COMPLETED },
      },
    });
    if (previousIncomplete > 0) {
      throw new ConflictException('Previous operation is incomplete');
    }
    const started = await this.prisma.productionOperation.updateMany({
      where: {
        id: operation.id,
        status: ProductionOperationStatus.READY,
      },
      data: {
        status: ProductionOperationStatus.RUNNING,
        startedAt: new Date(),
        confirmedByUserId: admin.id,
      },
    });
    if (started.count !== 1) {
      throw new ConflictException('Operation cannot be started');
    }
  }

  async completeOperation(admin: User, operationId: string) {
    this.assertAdmin(admin);
    await this.prisma.$transaction(async (transaction) => {
      const operation = await transaction.productionOperation.findUnique({
        where: { id: operationId },
        include: { productionRun: { select: { status: true } } },
      });
      if (operation === null)
        throw new NotFoundException('Operation not found');
      if (operation.status === ProductionOperationStatus.COMPLETED) return;
      if (
        operation.status !== ProductionOperationStatus.RUNNING ||
        operation.productionRun.status !== ProductionRunStatus.RUNNING
      ) {
        throw new ConflictException('Running operation is required');
      }
      const completedOperation =
        await transaction.productionOperation.updateMany({
          where: {
            id: operation.id,
            status: ProductionOperationStatus.RUNNING,
          },
          data: {
            status: ProductionOperationStatus.COMPLETED,
            completedAt: new Date(),
            confirmedByUserId: admin.id,
          },
        });
      if (completedOperation.count !== 1) {
        throw new ConflictException('Operation state was changed');
      }
      await transaction.productionOperation.updateMany({
        where: {
          productionRunId: operation.productionRunId,
          sequenceNumber: operation.sequenceNumber + 1,
          status: ProductionOperationStatus.PENDING,
        },
        data: { status: ProductionOperationStatus.READY },
      });
    });
  }

  async failOperation(
    admin: User,
    operationId: string,
    failureCode:
      | 'PAPER_DAMAGED'
      | 'TOOL_FAILURE'
      | 'PLOTTER_ALARM_REPORTED_MANUALLY'
      | 'OTHER',
    note: string,
  ) {
    this.assertAdmin(admin);
    const normalized = note.trim();
    if (normalized.length === 0 || normalized.length > 500) {
      throw new ConflictException('Failure note is required');
    }
    await this.prisma.$transaction(async (transaction) => {
      const operation = await transaction.productionOperation.findUnique({
        where: { id: operationId },
        include: { productionRun: true },
      });
      if (
        operation === null ||
        operation.status !== ProductionOperationStatus.RUNNING ||
        operation.productionRun.status !== ProductionRunStatus.RUNNING
      ) {
        throw new ConflictException('Running operation is required');
      }
      const completedAt = new Date();
      const failedOperation = await transaction.productionOperation.updateMany({
        where: {
          id: operation.id,
          status: ProductionOperationStatus.RUNNING,
        },
        data: {
          status: ProductionOperationStatus.FAILED,
          completedAt,
          confirmedByUserId: admin.id,
        },
      });
      const failedRun = await transaction.productionRun.updateMany({
        where: {
          id: operation.productionRunId,
          status: ProductionRunStatus.RUNNING,
        },
        data: {
          status: ProductionRunStatus.FAILED,
          completedAt,
          failureCode,
          failureNote: normalized,
        },
      });
      const failedJob = await transaction.productionJob.updateMany({
        where: {
          id: operation.productionRun.productionJobId,
          status: ProductionJobStatus.PRINTING,
        },
        data: {
          status: ProductionJobStatus.FAILED,
          failureCode,
          failureReason: normalized,
          version: { increment: 1 },
        },
      });
      if (
        failedOperation.count !== 1 ||
        failedRun.count !== 1 ||
        failedJob.count !== 1
      ) {
        throw new ConflictException('Production state was changed');
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'FAIL_PRODUCTION_OPERATION',
          entityType: 'ProductionOperation',
          entityId: operation.id,
          metadata: { failureCode, note: normalized },
        },
      });
    });
  }

  async finish(admin: User, runId: string) {
    this.assertAdmin(admin);
    return this.prisma.$transaction(async (transaction) => {
      const run = await transaction.productionRun.findUnique({
        where: { id: runId },
        include: { productionJob: true, operations: true },
      });
      if (run === null) throw new NotFoundException('Production run not found');
      if (run.status === ProductionRunStatus.COMPLETED) return run;
      if (
        run.status !== ProductionRunStatus.RUNNING ||
        run.operations.some(
          (operation) =>
            operation.status !== ProductionOperationStatus.COMPLETED,
        )
      ) {
        throw new ConflictException('All operations must be completed');
      }
      const completedAt = new Date();
      const completedRun = await transaction.productionRun.updateMany({
        where: { id: run.id, status: ProductionRunStatus.RUNNING },
        data: { status: ProductionRunStatus.COMPLETED, completedAt },
      });
      const completedJob = await transaction.productionJob.updateMany({
        where: {
          id: run.productionJobId,
          status: ProductionJobStatus.PRINTING,
        },
        data: {
          status: ProductionJobStatus.FINISHED,
          completedAt,
          version: { increment: 1 },
        },
      });
      if (completedRun.count !== 1 || completedJob.count !== 1) {
        throw new ConflictException('Production state was changed');
      }
      await this.completeOrderIfAllJobsFinished(
        transaction,
        run.productionJob.orderId,
        completedAt,
      );
      await transaction.orderEvent.create({
        data: {
          orderId: run.productionJob.orderId,
          type: 'PRODUCTION_COMPLETED',
          actorKind: 'ADMIN',
          actorUserId: admin.id,
          idempotencyKey: `production:${run.productionJobId}:completed`,
          metadata: { productionJobId: run.productionJobId, runId: run.id },
        },
      });
      return transaction.productionRun.findUniqueOrThrow({
        where: { id: run.id },
        include: { operations: { orderBy: { sequenceNumber: 'asc' } } },
      });
    });
  }

  /**
   * «✅ Готово»: the operator printed the job (by hand from the downloaded
   * `.nc` files) and closes it in one step. Allowed only after «▶️ В работу»
   * (job PRINTING): every open operation is completed, the run and the job
   * finish, and — when no other mandatory job of the order is left — the
   * order becomes READY and goes to delivery.
   */
  async markJobReady(
    admin: User,
    jobId: string,
    expectedVersion: number,
  ): Promise<MarkJobReadyResult> {
    this.assertAdmin(admin);
    return this.prisma.$transaction(
      async (transaction) => {
        const job = await transaction.productionJob.findUnique({
          where: { id: jobId },
          select: { id: true, orderId: true, status: true, version: true },
        });
        if (job === null) {
          throw new NotFoundException('Production job not found');
        }
        if (job.status === ProductionJobStatus.FINISHED) {
          return this.markReadyResult(transaction, job.orderId, false);
        }
        if (job.status !== ProductionJobStatus.PRINTING) {
          throw new ConflictException('Production job must be in work first');
        }
        if (job.version !== expectedVersion) {
          throw new ConflictException('Production job was changed');
        }
        const run = await transaction.productionRun.findFirst({
          where: {
            productionJobId: job.id,
            status: {
              in: [
                ProductionRunStatus.READY,
                ProductionRunStatus.RUNNING,
                ProductionRunStatus.PAUSED,
              ],
            },
          },
          include: {
            operations: { select: { id: true, status: true } },
            plotterAssignment: { select: { status: true } },
          },
        });
        if (run === null) {
          throw new ConflictException('Active production run is required');
        }
        if (
          run.plotterAssignment !== null &&
          !TERMINAL_ASSIGNMENT_STATUSES.has(run.plotterAssignment.status)
        ) {
          throw new ConflictException('Plotter agent is printing this job');
        }
        if (
          run.operations.some(
            (operation) =>
              operation.status === ProductionOperationStatus.FAILED,
          )
        ) {
          throw new ConflictException('Production run has a failed operation');
        }
        const completedAt = new Date();
        await transaction.productionOperation.updateMany({
          where: {
            productionRunId: run.id,
            status: {
              in: [
                ProductionOperationStatus.PENDING,
                ProductionOperationStatus.READY,
                ProductionOperationStatus.RUNNING,
              ],
            },
          },
          data: {
            status: ProductionOperationStatus.COMPLETED,
            startedAt: completedAt,
            completedAt,
            confirmedByUserId: admin.id,
          },
        });
        const completedRun = await transaction.productionRun.updateMany({
          where: { id: run.id, status: run.status },
          data: { status: ProductionRunStatus.COMPLETED, completedAt },
        });
        const completedJob = await transaction.productionJob.updateMany({
          where: {
            id: job.id,
            status: ProductionJobStatus.PRINTING,
            version: job.version,
          },
          data: {
            status: ProductionJobStatus.FINISHED,
            completedAt,
            version: { increment: 1 },
          },
        });
        if (completedRun.count !== 1 || completedJob.count !== 1) {
          throw new ConflictException('Production state was changed');
        }
        await this.completeOrderIfAllJobsFinished(
          transaction,
          job.orderId,
          completedAt,
        );
        await transaction.orderEvent.create({
          data: {
            orderId: job.orderId,
            type: 'PRODUCTION_COMPLETED',
            actorKind: 'ADMIN',
            actorUserId: admin.id,
            idempotencyKey: `production:${job.id}:completed`,
            metadata: { productionJobId: job.id, runId: run.id, manual: true },
          },
        });
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'MARK_PRODUCTION_READY',
            entityType: 'ProductionJob',
            entityId: job.id,
            metadata: { runId: run.id, orderId: job.orderId },
          },
        });
        return this.markReadyResult(transaction, job.orderId, true);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private async markReadyResult(
    transaction: Prisma.TransactionClient,
    orderId: string,
    changed: boolean,
  ): Promise<MarkJobReadyResult> {
    const remainingMandatoryJobs = await transaction.productionJob.count({
      where: {
        orderId,
        isMandatory: true,
        status: { not: ProductionJobStatus.FINISHED },
      },
    });
    return { orderId, changed, remainingMandatoryJobs };
  }

  /**
   * Once every mandatory job of the order is finished the order becomes
   * READY and `delivery.ready.v1` hands it to delivery (idempotent key).
   */
  private async completeOrderIfAllJobsFinished(
    transaction: Prisma.TransactionClient,
    orderId: string,
    completedAt: Date,
  ): Promise<void> {
    const unfinished = await transaction.productionJob.count({
      where: {
        orderId,
        isMandatory: true,
        status: { not: ProductionJobStatus.FINISHED },
      },
    });
    if (unfinished !== 0) return;
    await transaction.order.updateMany({
      where: { id: orderId, status: OrderStatus.IN_PRODUCTION },
      data: { status: OrderStatus.READY, version: { increment: 1 } },
    });
    await transaction.outboxMessage.upsert({
      where: { idempotencyKey: `outbox:delivery:${orderId}:ready` },
      create: {
        eventType: 'delivery.ready.v1',
        aggregateType: 'Order',
        aggregateId: orderId,
        idempotencyKey: `outbox:delivery:${orderId}:ready`,
        payload: { orderId, completedAt: completedAt.toISOString() },
      },
      update: {},
    });
  }

  async abort(admin: User, runId: string, note: string) {
    this.assertAdmin(admin);
    const normalized = note.trim();
    if (normalized.length === 0 || normalized.length > 500) {
      throw new ConflictException('Abort reason is required');
    }
    await this.prisma.$transaction(async (transaction) => {
      const run = await transaction.productionRun.findUnique({
        where: { id: runId },
      });
      if (run?.status === ProductionRunStatus.ABORTED) return;
      if (
        run === null ||
        (run.status !== ProductionRunStatus.READY &&
          run.status !== ProductionRunStatus.RUNNING &&
          run.status !== ProductionRunStatus.PAUSED)
      ) {
        throw new ConflictException('Active run is required');
      }
      const abortedRun = await transaction.productionRun.updateMany({
        where: {
          id: run.id,
          status: {
            in: [
              ProductionRunStatus.READY,
              ProductionRunStatus.RUNNING,
              ProductionRunStatus.PAUSED,
            ],
          },
        },
        data: {
          status: ProductionRunStatus.ABORTED,
          completedAt: new Date(),
          failureCode: 'OPERATOR_ABORTED',
          failureNote: normalized,
        },
      });
      const abortedJob = await transaction.productionJob.updateMany({
        where: {
          id: run.productionJobId,
          status: ProductionJobStatus.PRINTING,
        },
        data: {
          status: ProductionJobStatus.FAILED,
          failureCode: 'OPERATOR_ABORTED',
          failureReason: normalized,
          version: { increment: 1 },
        },
      });
      if (abortedRun.count !== 1 || abortedJob.count !== 1) {
        throw new ConflictException('Production state was changed');
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'ABORT_PRODUCTION_RUN',
          entityType: 'ProductionRun',
          entityId: run.id,
          metadata: { reason: normalized },
        },
      });
    });
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }

  private async assertArtifactsIntact(jobId: string): Promise<void> {
    const artifacts = await this.prisma.productionArtifact.findMany({
      where: { productionJobId: jobId },
      select: {
        kind: true,
        storageKey: true,
        sha256: true,
        sizeBytes: true,
      },
    });
    if (
      !artifacts.some(
        (artifact) => artifact.kind === ProductionArtifactKind.NC,
      ) ||
      !artifacts.some(
        (artifact) => artifact.kind === ProductionArtifactKind.MANIFEST,
      )
    ) {
      throw new ConflictException('Validated NC artifacts are required');
    }
    for (const artifact of artifacts) {
      const expectedSize = Number(artifact.sizeBytes);
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of await this.storage.openReadStream(
        artifact.storageKey,
      )) {
        const buffer = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(String(chunk));
        size += buffer.length;
        if (size > expectedSize) {
          throw new ConflictException('Artifact checksum mismatch');
        }
        hash.update(buffer);
      }
      if (size !== expectedSize || hash.digest('hex') !== artifact.sha256) {
        throw new ConflictException('Artifact checksum mismatch');
      }
    }
  }
}
