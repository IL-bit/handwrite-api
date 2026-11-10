import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Order, User } from '../../generated/prisma/client.js';
import {
  DocumentAnalysisStatus,
  OrderActorKind,
  OrderStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { assertOrderMutable } from './order-state.js';
import type { ConfigureOrderInput, OrderSummary } from './orders.types.js';

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}

function hasA3(paperSizes: unknown): boolean {
  return (
    Array.isArray(paperSizes) &&
    paperSizes.some((paper: unknown) => {
      if (typeof paper !== 'object' || paper === null || !('name' in paper)) {
        return false;
      }
      return (paper as Record<string, unknown>).name === 'A3';
    })
  );
}

@Injectable()
export class OrdersService {
  constructor(private readonly prisma: PrismaService) {}

  async createOrGetDraft(user: User, idempotencyKey: string): Promise<Order> {
    const existing = await this.findActiveDraft(user.id);
    if (existing !== null) return existing;

    try {
      return await this.prisma.$transaction(async (transaction) => {
        const order = await transaction.order.create({
          data: { userId: user.id },
        });
        await transaction.orderEvent.create({
          data: {
            orderId: order.id,
            type: 'ORDER_CREATED',
            actorKind: OrderActorKind.USER,
            actorUserId: user.id,
            idempotencyKey,
            metadata: { publicId: order.publicId },
          },
        });
        return order;
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const concurrent = await this.findActiveDraft(user.id);
      if (concurrent === null) throw error;
      return concurrent;
    }
  }

  findActiveDraft(userId: string): Promise<Order | null> {
    return this.prisma.order.findFirst({
      where: {
        userId,
        status: { in: [OrderStatus.CREATED, OrderStatus.CONFIGURING] },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async configure(
    user: User,
    orderId: string,
    input: ConfigureOrderInput,
    idempotencyKey: string,
  ): Promise<Order> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      assertOrderMutable(order.status);
      if (
        input.requestedDeadline !== undefined &&
        input.requestedDeadline.getTime() <= Date.now()
      ) {
        throw new ConflictException('Deadline must be in the future');
      }
      const updated = await transaction.order.updateMany({
        where: { id: order.id, version: order.version },
        data: {
          ...input,
          status: OrderStatus.CONFIGURING,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new ConflictException('Order was changed');
      await transaction.orderEvent.create({
        data: {
          orderId: order.id,
          type: 'ORDER_CONFIGURED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: {
            changed: Object.keys(input),
          },
        },
      });
      return transaction.order.findUniqueOrThrow({ where: { id: order.id } });
    });
  }

  async cancel(
    user: User,
    orderId: string,
    idempotencyKey: string,
  ): Promise<Order> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      if (order.status === OrderStatus.CANCELLED) return order;
      assertOrderMutable(order.status);
      const now = new Date();
      const updated = await transaction.order.updateMany({
        where: { id: order.id, version: order.version },
        data: {
          status: OrderStatus.CANCELLED,
          cancelledAt: now,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new ConflictException('Order was changed');
      await transaction.orderFile.updateMany({
        where: { orderId: order.id, isCurrent: true },
        data: { isCurrent: false, deleteAfter: now },
      });
      await transaction.orderEvent.create({
        data: {
          orderId: order.id,
          type: 'ORDER_CANCELLED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: {},
        },
      });
      return transaction.order.findUniqueOrThrow({ where: { id: order.id } });
    });
  }

  async acceptA3Risk(
    user: User,
    orderId: string,
    analysisId: string,
    idempotencyKey: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      assertOrderMutable(order.status);
      const analysis = await transaction.documentAnalysis.findFirst({
        where: {
          id: analysisId,
          orderId,
          status: DocumentAnalysisStatus.COMPLETED,
          orderFile: { isCurrent: true },
        },
      });
      if (analysis === null || !hasA3(analysis.paperSizes)) {
        throw new ConflictException('A3 confirmation is not applicable');
      }
      if (order.a3RiskAcceptedAnalysisId === analysis.id) return;
      const acceptedAt = new Date();
      await transaction.order.update({
        where: { id: order.id },
        data: {
          a3RiskAcceptedAt: acceptedAt,
          a3RiskAcceptedAnalysisId: analysis.id,
          version: { increment: 1 },
        },
      });
      await transaction.orderEvent.create({
        data: {
          orderId,
          type: 'A3_RISK_ACCEPTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: { analysisId },
        },
      });
    });
  }

  async getSummary(user: User, orderId: string): Promise<OrderSummary> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        files: {
          where: { isCurrent: true },
          take: 1,
          include: { analyses: { orderBy: { version: 'desc' }, take: 1 } },
        },
      },
    });
    this.assertOwned(order, user.id);
    const file = order.files[0] ?? null;
    const analysis = file?.analyses[0] ?? null;
    const a3 = hasA3(analysis?.paperSizes);
    return {
      publicId: order.publicId,
      status: order.status,
      requestedDeadline: order.requestedDeadline,
      urgency: order.urgency,
      mediaType: order.mediaType,
      fileName: file?.originalName ?? null,
      analysisStatus: analysis?.status ?? null,
      pageCount: analysis?.pageCount ?? null,
      hasA3: a3,
      a3Accepted: a3 && order.a3RiskAcceptedAnalysisId === analysis?.id,
    };
  }

  async getCurrentAnalysisId(
    user: User,
    orderId: string,
  ): Promise<string | null> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    this.assertOwned(order, user.id);
    const analysis = await this.prisma.documentAnalysis.findFirst({
      where: { orderId, orderFile: { isCurrent: true } },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    return analysis?.id ?? null;
  }

  private assertOwned<T extends { userId: string }>(
    order: T | null,
    userId: string,
  ): asserts order is T {
    if (order === null) throw new NotFoundException('Order not found');
    if (order.userId !== userId)
      throw new ForbiddenException('Order access denied');
  }
}
