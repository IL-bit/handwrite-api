import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import {
  DeliveryJobStatus,
  DeliveryJobType,
  DeliveryProposalStatus,
  DeliveryStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { DeliveryApplicationService } from './delivery-application.service.js';

const POLL_INTERVAL_MS = 2_000;

@Injectable()
export class DeliveryWorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DeliveryWorkerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly deliveries: DeliveryApplicationService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.runSafely(), POLL_INTERVAL_MS);
    this.timer.unref();
    void this.runSafely();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (await this.processDeliveryEvent()) return;
      if (await this.reconcileMissingDelivery()) return;
      const staleBefore = new Date(Date.now() - 15 * 60_000);
      await this.prisma.deliveryJob.updateMany({
        where: {
          status: DeliveryJobStatus.PROCESSING,
          attempts: { gte: 5 },
          lockedAt: { lt: staleBefore },
        },
        data: {
          status: DeliveryJobStatus.FAILED,
          lockedAt: null,
          lastErrorCode: 'DELIVERY_JOB_LEASE_EXHAUSTED',
        },
      });
      const job = await this.prisma.deliveryJob.findFirst({
        where: {
          attempts: { lt: 5 },
          availableAt: { lte: new Date() },
          OR: [
            { status: DeliveryJobStatus.PENDING },
            {
              status: DeliveryJobStatus.PROCESSING,
              lockedAt: { lt: staleBefore },
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
        include: { proposal: true, delivery: true },
      });
      if (job === null) return;
      const claimed = await this.prisma.deliveryJob.updateMany({
        where: {
          id: job.id,
          attempts: job.attempts,
          OR: [
            { status: DeliveryJobStatus.PENDING },
            {
              status: DeliveryJobStatus.PROCESSING,
              lockedAt: { lt: staleBefore },
            },
          ],
        },
        data: {
          status: DeliveryJobStatus.PROCESSING,
          attempts: { increment: 1 },
          lockedAt: new Date(),
        },
      });
      if (claimed.count !== 1) return;
      try {
        if (job.type === DeliveryJobType.EXPIRE_PROPOSAL) {
          await this.expireProposal(job);
        } else {
          await this.enqueueNotification(job);
        }
        await this.prisma.deliveryJob.update({
          where: { id: job.id },
          data: {
            status: DeliveryJobStatus.COMPLETED,
            lockedAt: null,
            lastErrorCode: null,
          },
        });
      } catch (error) {
        const attempts = job.attempts + 1;
        await this.prisma.deliveryJob.update({
          where: { id: job.id },
          data: {
            status:
              attempts >= 5
                ? DeliveryJobStatus.FAILED
                : DeliveryJobStatus.PENDING,
            availableAt: new Date(Date.now() + 10_000 * 2 ** attempts),
            lockedAt: null,
            lastErrorCode: 'DELIVERY_JOB_FAILED',
          },
        });
        throw error;
      }
    } finally {
      this.running = false;
    }
  }

  private async expireProposal(job: {
    proposalId: string | null;
    proposalVersion: number | null;
  }): Promise<void> {
    if (job.proposalId === null || job.proposalVersion === null) return;
    await this.prisma.$transaction(async (transaction) => {
      const expired = await transaction.deliveryProposal.updateMany({
        where: {
          id: job.proposalId!,
          version: job.proposalVersion!,
          status: DeliveryProposalStatus.PROPOSED,
          expiresAt: { lte: new Date() },
        },
        data: {
          status: DeliveryProposalStatus.EXPIRED,
          version: { increment: 1 },
        },
      });
      if (expired.count === 1) {
        const proposal = await transaction.deliveryProposal.findUniqueOrThrow({
          where: { id: job.proposalId! },
        });
        await transaction.delivery.updateMany({
          where: {
            id: proposal.deliveryId,
            status: DeliveryStatus.SCHEDULING,
          },
          data: { acceptedProposalId: null, version: { increment: 1 } },
        });
      }
    });
  }

  private async enqueueNotification(job: {
    id: string;
    deliveryId: string;
    proposalId: string | null;
    proposalVersion: number | null;
    type: DeliveryJobType;
  }): Promise<void> {
    if (job.proposalId !== null && job.proposalVersion !== null) {
      const proposal = await this.prisma.deliveryProposal.findUnique({
        where: { id: job.proposalId },
      });
      const permittedStatus =
        job.type === DeliveryJobType.SEND_PROPOSAL
          ? DeliveryProposalStatus.PROPOSED
          : DeliveryProposalStatus.ACCEPTED;
      if (
        proposal === null ||
        proposal.version !== job.proposalVersion ||
        proposal.status !== permittedStatus
      ) {
        return;
      }
    }
    await this.prisma.outboxMessage.upsert({
      where: { idempotencyKey: `outbox:delivery-job:${job.id}` },
      create: {
        eventType: 'delivery.notification-requested.v1',
        aggregateType: 'Delivery',
        aggregateId: job.deliveryId,
        idempotencyKey: `outbox:delivery-job:${job.id}`,
        payload: {
          deliveryId: job.deliveryId,
          proposalId: job.proposalId,
          type: job.type,
        },
      },
      update: {},
    });
  }

  private async processDeliveryEvent(): Promise<boolean> {
    const message = await this.prisma.outboxMessage.findFirst({
      where: {
        eventType: {
          in: ['delivery.ready.v1', 'delivery.notebook-intake-required.v1'],
        },
        processedAt: null,
        attempts: { lt: 10 },
        availableAt: { lte: new Date() },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (message === null) return false;
    const payload = message.payload;
    const orderId =
      typeof payload === 'object' &&
      payload !== null &&
      !Array.isArray(payload) &&
      typeof payload.orderId === 'string'
        ? payload.orderId
        : null;
    if (orderId === null) throw new Error('INVALID_DELIVERY_EVENT');
    try {
      if (message.eventType === 'delivery.ready.v1') {
        await this.deliveries.ensureFinalDelivery(orderId);
      } else {
        await this.deliveries.ensureNotebookIntake(orderId);
      }
      await this.prisma.outboxMessage.updateMany({
        where: { id: message.id, processedAt: null },
        data: {
          processedAt: new Date(),
          attempts: { increment: 1 },
          lastErrorCode: null,
        },
      });
    } catch (error) {
      await this.prisma.outboxMessage.updateMany({
        where: { id: message.id, processedAt: null },
        data: {
          attempts: { increment: 1 },
          availableAt: new Date(Date.now() + 10_000),
          lastErrorCode: 'DELIVERY_OUTBOX_FAILED',
        },
      });
      throw error;
    }
    return true;
  }

  private async reconcileMissingDelivery(): Promise<boolean> {
    const readyOrder = await this.prisma.order.findFirst({
      where: {
        status: 'READY',
        deliveries: { none: { type: 'FINAL_DELIVERY' } },
      },
      orderBy: { updatedAt: 'asc' },
      select: { id: true },
    });
    if (readyOrder !== null) {
      await this.deliveries.ensureFinalDelivery(readyOrder.id);
      return true;
    }
    const heldNotebookJob = await this.prisma.productionJob.findFirst({
      where: {
        mediaAvailable: false,
        order: {
          selectedMediaType: { is: { kind: 'CLIENT_NOTEBOOK' } },
          deliveries: { none: { type: 'CLIENT_NOTEBOOK_INTAKE' } },
        },
      },
      orderBy: { createdAt: 'asc' },
      select: { orderId: true },
    });
    if (heldNotebookJob === null) return false;
    await this.deliveries.ensureNotebookIntake(heldNotebookJob.orderId);
    return true;
  }

  private async runSafely(): Promise<void> {
    try {
      await this.runOnce();
    } catch {
      this.logger.warn(
        { errorCode: 'DELIVERY_WORKER_FAILED' },
        'Delivery worker iteration failed',
      );
    }
  }
}
