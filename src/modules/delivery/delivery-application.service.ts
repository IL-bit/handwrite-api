import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  DeliveryCompletionPolicy,
  DeliveryJobStatus,
  DeliveryJobType,
  DeliveryProposalStatus,
  DeliveryStatus,
  DeliveryType,
  OrderStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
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
export class DeliveryApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  listForAdmin(admin: User) {
    this.assertAdmin(admin);
    return this.prisma.delivery.findMany({
      where: { status: { not: DeliveryStatus.CANCELLED } },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        order: { select: { publicId: true } },
        type: true,
        status: true,
        version: true,
        acceptedProposalId: true,
        completionPolicy: true,
      },
    });
  }

  getForAdmin(admin: User, deliveryId: string) {
    this.assertAdmin(admin);
    return this.prisma.delivery.findUnique({
      where: { id: deliveryId },
      select: {
        id: true,
        order: { select: { publicId: true } },
        type: true,
        status: true,
        version: true,
        acceptedProposalId: true,
        completionPolicy: true,
      },
    });
  }

  async ensureFinalDelivery(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (order === null || order.status !== OrderStatus.READY) {
      throw new ConflictException('Ready order is required');
    }
    return this.ensureDelivery(orderId, DeliveryType.FINAL_DELIVERY);
  }

  async ensureNotebookIntake(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { selectedMediaType: { select: { kind: true } } },
    });
    if (order === null || order.selectedMediaType?.kind !== 'CLIENT_NOTEBOOK') {
      throw new ConflictException('Client notebook order is required');
    }
    return this.ensureDelivery(orderId, DeliveryType.CLIENT_NOTEBOOK_INTAKE);
  }

  async createProposal(
    admin: User,
    deliveryId: string,
    input: {
      location: string;
      startsAt: Date;
      endsAt: Date;
      expiresAt?: Date;
      expectedVersion: number;
    },
  ) {
    this.assertAdmin(admin);
    const location = input.location.trim();
    const now = new Date();
    const defaultExpiry = new Date(
      now.getTime() +
        this.config.get('DELIVERY_PROPOSAL_TTL_HOURS', { infer: true }) *
          3_600_000,
    );
    const expiresAt =
      input.expiresAt ??
      new Date(Math.min(defaultExpiry.getTime(), input.startsAt.getTime()));
    if (
      location.length === 0 ||
      location.length > 300 ||
      input.startsAt.getTime() <= now.getTime() ||
      input.endsAt.getTime() <= input.startsAt.getTime() ||
      expiresAt.getTime() <= now.getTime() ||
      expiresAt.getTime() > input.startsAt.getTime()
    ) {
      throw new ConflictException('Valid future delivery interval is required');
    }
    return this.prisma.$transaction(
      async (transaction) => {
        const delivery = await transaction.delivery.findUnique({
          where: { id: deliveryId },
        });
        if (
          delivery === null ||
          delivery.version !== input.expectedVersion ||
          (delivery.status !== DeliveryStatus.SCHEDULING &&
            delivery.status !== DeliveryStatus.SCHEDULED)
        ) {
          throw new ConflictException('Delivery was changed');
        }
        await transaction.deliveryProposal.updateMany({
          where: {
            deliveryId,
            status: {
              in: [
                DeliveryProposalStatus.PROPOSED,
                DeliveryProposalStatus.ACCEPTED,
              ],
            },
          },
          data: {
            status: DeliveryProposalStatus.CANCELLED,
            version: { increment: 1 },
          },
        });
        await transaction.deliveryJob.updateMany({
          where: {
            deliveryId,
            status: DeliveryJobStatus.PENDING,
          },
          data: { status: DeliveryJobStatus.CANCELLED },
        });
        const sequenceNumber =
          (await transaction.deliveryProposal.count({
            where: { deliveryId },
          })) + 1;
        const proposal = await transaction.deliveryProposal.create({
          data: {
            deliveryId,
            sequenceNumber,
            location,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            timezone: this.config.get('DELIVERY_TIMEZONE', { infer: true }),
            expiresAt,
            proposedByUserId: admin.id,
          },
        });
        await transaction.delivery.update({
          where: { id: deliveryId },
          data: {
            status: DeliveryStatus.SCHEDULING,
            acceptedProposalId: null,
            version: { increment: 1 },
          },
        });
        await transaction.deliveryJob.createMany({
          data: [
            {
              deliveryId,
              proposalId: proposal.id,
              proposalVersion: proposal.version,
              type: DeliveryJobType.SEND_PROPOSAL,
              idempotencyKey: `delivery:proposal:${proposal.id}:send:v${proposal.version}`,
            },
            {
              deliveryId,
              proposalId: proposal.id,
              proposalVersion: proposal.version,
              type: DeliveryJobType.EXPIRE_PROPOSAL,
              availableAt: expiresAt,
              idempotencyKey: `delivery:proposal:${proposal.id}:expire:v${proposal.version}`,
            },
          ],
        });
        return proposal;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async respond(
    client: User,
    proposalId: string,
    expectedVersion: number,
    action: 'ACCEPT' | 'DECLINE',
    message?: string,
  ) {
    const normalizedMessage = message?.trim() || null;
    if ((normalizedMessage?.length ?? 0) > 500) {
      throw new ConflictException('Response message is too long');
    }
    return this.prisma.$transaction(async (transaction) => {
      const proposal = await transaction.deliveryProposal.findUnique({
        where: { id: proposalId },
        include: { delivery: { include: { order: true } } },
      });
      if (proposal === null) throw new NotFoundException('Proposal not found');
      if (proposal.delivery.order.userId !== client.id || client.isBlocked) {
        throw new ForbiddenException('Proposal access denied');
      }
      if (
        proposal.status !== DeliveryProposalStatus.PROPOSED ||
        proposal.version !== expectedVersion ||
        proposal.expiresAt.getTime() <= Date.now()
      ) {
        throw new ConflictException('Proposal is no longer active');
      }
      const respondedAt = new Date();
      const status =
        action === 'ACCEPT'
          ? DeliveryProposalStatus.ACCEPTED
          : DeliveryProposalStatus.DECLINED;
      const updated = await transaction.deliveryProposal.updateMany({
        where: {
          id: proposal.id,
          status: DeliveryProposalStatus.PROPOSED,
          version: expectedVersion,
        },
        data: {
          status,
          clientResponseMessage: normalizedMessage,
          respondedAt,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1)
        throw new ConflictException('Proposal was changed');
      await transaction.deliveryJob.updateMany({
        where: {
          proposalId,
          type: DeliveryJobType.EXPIRE_PROPOSAL,
          status: DeliveryJobStatus.PENDING,
        },
        data: { status: DeliveryJobStatus.CANCELLED },
      });
      if (action === 'ACCEPT') {
        await transaction.delivery.update({
          where: { id: proposal.deliveryId },
          data: {
            status: DeliveryStatus.SCHEDULED,
            acceptedProposalId: proposal.id,
            version: { increment: 1 },
          },
        });
        const reminderAt = new Date(
          proposal.startsAt.getTime() -
            this.config.get('DELIVERY_REMINDER_BEFORE_MINUTES', {
              infer: true,
            }) *
              60_000,
        );
        if (reminderAt.getTime() > Date.now()) {
          await transaction.deliveryJob.create({
            data: {
              deliveryId: proposal.deliveryId,
              proposalId: proposal.id,
              proposalVersion: expectedVersion + 1,
              type: DeliveryJobType.SEND_REMINDER,
              availableAt: reminderAt,
              idempotencyKey: `delivery:proposal:${proposal.id}:reminder:v${expectedVersion + 1}`,
            },
          });
        }
      } else {
        await transaction.delivery.update({
          where: { id: proposal.deliveryId },
          data: {
            status: DeliveryStatus.SCHEDULING,
            acceptedProposalId: null,
            version: { increment: 1 },
          },
        });
      }
      return transaction.deliveryProposal.findUniqueOrThrow({
        where: { id: proposal.id },
      });
    });
  }

  async handOver(admin: User, deliveryId: string, expectedVersion: number) {
    this.assertAdmin(admin);
    return this.prisma.$transaction(async (transaction) => {
      const delivery = await transaction.delivery.findUnique({
        where: { id: deliveryId },
      });
      if (
        delivery?.status === DeliveryStatus.HANDED_OVER ||
        delivery?.status === DeliveryStatus.CONFIRMED
      ) {
        return delivery;
      }
      if (
        delivery === null ||
        delivery.type !== DeliveryType.FINAL_DELIVERY ||
        delivery.status !== DeliveryStatus.SCHEDULED ||
        delivery.acceptedProposalId === null ||
        delivery.version !== expectedVersion
      ) {
        throw new ConflictException('Scheduled delivery was changed');
      }
      const now = new Date();
      const updated = await transaction.delivery.updateMany({
        where: {
          id: delivery.id,
          status: DeliveryStatus.SCHEDULED,
          version: expectedVersion,
        },
        data: {
          status:
            delivery.completionPolicy === DeliveryCompletionPolicy.ADMIN_ONLY
              ? DeliveryStatus.CONFIRMED
              : DeliveryStatus.HANDED_OVER,
          handedOverAt: now,
          adminConfirmedAt: now,
          handedOverByUserId: admin.id,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1)
        throw new ConflictException('Delivery was changed');
      await transaction.deliveryJob.updateMany({
        where: { deliveryId, status: DeliveryJobStatus.PENDING },
        data: { status: DeliveryJobStatus.CANCELLED },
      });
      await transaction.delivery.updateMany({
        where: {
          orderId: delivery.orderId,
          type: DeliveryType.CLIENT_NOTEBOOK_INTAKE,
          intakeConfirmedAt: { not: null },
          notebookReturnedAt: null,
        },
        data: { notebookReturnedAt: now, version: { increment: 1 } },
      });
      if (delivery.completionPolicy === DeliveryCompletionPolicy.ADMIN_ONLY) {
        await this.completeOrder(
          transaction,
          delivery.orderId,
          delivery.id,
          now,
        );
      } else {
        await transaction.deliveryJob.create({
          data: {
            deliveryId,
            type: DeliveryJobType.SEND_HANDOVER_CONFIRMATION_REQUEST,
            idempotencyKey: `delivery:${delivery.id}:request-client-confirmation`,
          },
        });
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'HAND_OVER_ORDER',
          entityType: 'Delivery',
          entityId: delivery.id,
          metadata: { orderId: delivery.orderId },
        },
      });
      return transaction.delivery.findUniqueOrThrow({
        where: { id: delivery.id },
      });
    });
  }

  async confirmReceipt(client: User, deliveryId: string) {
    return this.prisma.$transaction(async (transaction) => {
      const delivery = await transaction.delivery.findUnique({
        where: { id: deliveryId },
        include: { order: true },
      });
      if (delivery === null) throw new NotFoundException('Delivery not found');
      if (delivery.order.userId !== client.id || client.isBlocked) {
        throw new ForbiddenException('Delivery access denied');
      }
      if (delivery.status === DeliveryStatus.CONFIRMED) return delivery;
      if (
        delivery.status !== DeliveryStatus.HANDED_OVER ||
        delivery.adminConfirmedAt === null
      ) {
        throw new ConflictException('Admin handover confirmation is required');
      }
      const confirmedAt = new Date();
      await transaction.delivery.update({
        where: { id: delivery.id },
        data: {
          status: DeliveryStatus.CONFIRMED,
          clientConfirmedAt: confirmedAt,
          version: { increment: 1 },
        },
      });
      await this.completeOrder(
        transaction,
        delivery.orderId,
        delivery.id,
        confirmedAt,
      );
      return transaction.delivery.findUniqueOrThrow({
        where: { id: delivery.id },
      });
    });
  }

  async confirmNotebookIntake(
    admin: User,
    deliveryId: string,
    expectedVersion: number,
    description: string,
  ) {
    this.assertAdmin(admin);
    const normalized = description.trim();
    if (normalized.length === 0 || normalized.length > 200) {
      throw new ConflictException('Safe notebook description is required');
    }
    return this.prisma.$transaction(async (transaction) => {
      const delivery = await transaction.delivery.findUnique({
        where: { id: deliveryId },
      });
      if (delivery !== null && delivery.intakeConfirmedAt !== null)
        return delivery;
      if (
        delivery === null ||
        delivery.type !== DeliveryType.CLIENT_NOTEBOOK_INTAKE ||
        delivery.status !== DeliveryStatus.SCHEDULED ||
        delivery.version !== expectedVersion
      ) {
        throw new ConflictException('Scheduled notebook intake is required');
      }
      const now = new Date();
      await transaction.delivery.update({
        where: { id: delivery.id },
        data: {
          status: DeliveryStatus.CONFIRMED,
          handedOverAt: now,
          adminConfirmedAt: now,
          intakeConfirmedAt: now,
          intakeConfirmedById: admin.id,
          notebookDescription: normalized,
          version: { increment: 1 },
        },
      });
      await transaction.productionJob.updateMany({
        where: { orderId: delivery.orderId, mediaAvailable: false },
        data: {
          mediaAvailable: true,
          mediaHoldReason: null,
          version: { increment: 1 },
        },
      });
      await transaction.productionJob.updateMany({
        where: {
          orderId: delivery.orderId,
          status: 'COMPILING',
          mediaAvailable: true,
          artifacts: { some: {} },
        },
        data: { status: 'READY_TO_PRINT', version: { increment: 1 } },
      });
      await transaction.orderEvent.create({
        data: {
          orderId: delivery.orderId,
          type: 'CLIENT_NOTEBOOK_INTAKE_CONFIRMED',
          actorKind: 'ADMIN',
          actorUserId: admin.id,
          idempotencyKey: `delivery:${delivery.id}:notebook-intake`,
          metadata: { deliveryId: delivery.id },
        },
      });
      return transaction.delivery.findUniqueOrThrow({
        where: { id: delivery.id },
      });
    });
  }

  private async ensureDelivery(orderId: string, type: DeliveryType) {
    try {
      return await this.prisma.delivery.upsert({
        where: { orderId_type: { orderId, type } },
        create: {
          orderId,
          type,
          completionPolicy: this.config.get<DeliveryCompletionPolicy>(
            'DELIVERY_COMPLETION_POLICY',
          ),
          completionRuleVersion: 1,
        },
        update: {},
      });
    } catch (error) {
      if (isConcurrentWrite(error)) {
        return this.prisma.delivery.findUniqueOrThrow({
          where: { orderId_type: { orderId, type } },
        });
      }
      throw error;
    }
  }

  private async completeOrder(
    transaction: Prisma.TransactionClient,
    orderId: string,
    deliveryId: string,
    completedAt: Date,
  ): Promise<void> {
    const completed = await transaction.order.updateMany({
      where: { id: orderId, status: OrderStatus.READY },
      data: { status: OrderStatus.COMPLETED, version: { increment: 1 } },
    });
    if (completed.count === 0) {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      if (order?.status === OrderStatus.COMPLETED) return;
      throw new ConflictException('Ready order is required');
    }
    await transaction.orderEvent.create({
      data: {
        orderId,
        type: 'ORDER_COMPLETED',
        actorKind: 'SYSTEM',
        idempotencyKey: `delivery:${deliveryId}:order-completed`,
        metadata: { deliveryId, completedAt: completedAt.toISOString() },
      },
    });
    await transaction.outboxMessage.create({
      data: {
        eventType: 'delivery.confirmed.v1',
        aggregateType: 'Delivery',
        aggregateId: deliveryId,
        idempotencyKey: `outbox:delivery:${deliveryId}:confirmed`,
        payload: {
          deliveryId,
          orderId,
          completedAt: completedAt.toISOString(),
        },
      },
    });
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
