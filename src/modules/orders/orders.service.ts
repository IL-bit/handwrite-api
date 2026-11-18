import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Order, Prisma, User } from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingPreparationStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  DocumentAnalysisStatus,
  OrderActorKind,
  OrderStatus,
  ProductionHoldReason,
  PricingConfigurationStatus,
  WritingStyle,
} from '../../generated/prisma/enums.js';
import { parseHandwritingAsset } from '../compiler/handwriting/handwriting-engine.js';
import { assetSupportsCursive } from '../compiler/handwriting/cursive.js';
import { validatePricingRules } from '../pricing/pricing-rules.js';
import { PrismaService } from '../../database/prisma.service.js';
import { SYSTEM_HANDWRITING_CODES } from '../catalog/system-handwriting.js';
import { assertOrderMutable } from './order-state.js';
import { pageCountForMedia } from '../document-processing/paper-size.js';
import type {
  ConfigureOrderInput,
  OrderSummary,
  PricingCatalogSelection,
  ToolSelectionInput,
} from './orders.types.js';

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
        status: {
          in: [
            OrderStatus.CREATED,
            OrderStatus.CONFIGURING,
            OrderStatus.AWAITING_PAYMENT,
          ],
        },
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
      await this.assertNoIssuedInvoice(transaction, order.id);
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
      await this.invalidatePricing(transaction, order.id);
      await this.invalidateCapacity(transaction, order.id);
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
      await this.assertNoIssuedInvoice(transaction, order.id);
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
      await this.invalidatePricing(transaction, order.id);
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
      await this.assertNoIssuedInvoice(transaction, order.id);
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
      await this.invalidatePricing(transaction, order.id);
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
        selectedMediaType: { select: { metadata: true } },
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
      mediaTypeId: order.mediaTypeId,
      tariffVersionId: order.tariffVersionId,
      handwritingProfileId: order.handwritingProfileId,
      fileName: file?.originalName ?? null,
      analysisStatus: analysis?.status ?? null,
      analysisFailureCode:
        analysis?.status === DocumentAnalysisStatus.FAILED
          ? analysis.failureCode
          : null,
      analysisPaperSizes: analysis?.paperSizes ?? null,
      // Only a completed analysis has a trustworthy volume; A5 sheets and
      // notebooks count pages of the 135 × 190 mm layout.
      pageCount:
        analysis?.status === DocumentAnalysisStatus.COMPLETED
          ? pageCountForMedia(
              analysis,
              order.selectedMediaType?.metadata ?? null,
            )
          : null,
      hasA3: a3,
      a3Accepted: a3 && order.a3RiskAcceptedAnalysisId === analysis?.id,
    };
  }

  async selectTariff(
    user: User,
    orderId: string,
    tariffVersionId: string,
    idempotencyKey: string,
  ): Promise<Order> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      assertOrderMutable(order.status);
      await this.assertNoIssuedInvoice(transaction, order.id);
      const now = new Date();
      const tariff = await transaction.tariffVersion.findFirst({
        where: {
          id: tariffVersionId,
          tariff: { isActive: true },
          validFrom: { lte: now },
          OR: [{ validTo: null }, { validTo: { gt: now } }],
        },
      });
      const pricing = await transaction.pricingConfigurationVersion.findFirst({
        where: { status: PricingConfigurationStatus.PUBLISHED },
        orderBy: { version: 'desc' },
      });
      if (
        tariff === null ||
        pricing === null ||
        validatePricingRules(pricing.rules).tariffPricesByVersion[tariff.id] ===
          undefined
      ) {
        throw new ConflictException('Tariff version is unavailable');
      }
      if (order.tariffVersionId === tariff.id) return order;
      await this.updateSelection(transaction, order, {
        tariffVersionId: tariff.id,
      });
      await transaction.orderEvent.create({
        data: {
          orderId,
          type: 'ORDER_TARIFF_SELECTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: { tariffVersionId: tariff.id },
        },
      });
      return transaction.order.findUniqueOrThrow({ where: { id: orderId } });
    });
  }

  async selectMedia(
    user: User,
    orderId: string,
    mediaTypeId: string,
    idempotencyKey: string,
  ): Promise<Order> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      assertOrderMutable(order.status);
      await this.assertNoIssuedInvoice(transaction, order.id);
      const media = await transaction.mediaType.findFirst({
        where: { id: mediaTypeId, isActive: true, kind: { not: null } },
      });
      const pricing = await transaction.pricingConfigurationVersion.findFirst({
        where: { status: PricingConfigurationStatus.PUBLISHED },
        orderBy: { version: 'desc' },
      });
      if (
        media === null ||
        pricing === null ||
        validatePricingRules(pricing.rules).mediaPrices?.[media.id] ===
          undefined
      ) {
        throw new ConflictException('Media type is unavailable');
      }
      if (order.mediaTypeId === media.id) return order;
      await this.updateSelection(transaction, order, { mediaTypeId: media.id });
      await transaction.orderEvent.create({
        data: {
          orderId,
          type: 'ORDER_MEDIA_SELECTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: { mediaTypeId: media.id, kind: media.kind },
        },
      });
      return transaction.order.findUniqueOrThrow({ where: { id: orderId } });
    });
  }

  async selectHandwriting(
    user: User,
    orderId: string,
    handwritingProfileId: string,
    idempotencyKey: string,
  ): Promise<Order> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      assertOrderMutable(order.status);
      await this.assertNoIssuedInvoice(transaction, order.id);
      const handwriting = await transaction.handwritingProfile.findFirst({
        where: {
          id: handwritingProfileId,
          OR: [
            {
              type: HandwritingProfileType.PRESET,
              ownerId: null,
              systemCode: { in: SYSTEM_HANDWRITING_CODES },
              status: HandwritingProfileStatus.ACTIVE,
              assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
            },
            {
              type: HandwritingProfileType.CUSTOM,
              ownerId: user.id,
              status: {
                in: [
                  HandwritingProfileStatus.DRAFT,
                  HandwritingProfileStatus.ACTIVE,
                ],
              },
              preparation: { isNot: null },
            },
          ],
        },
        include: { preparation: { select: { status: true } } },
      });
      if (handwriting === null) {
        throw new ConflictException('Handwriting profile is unavailable');
      }
      if (order.handwritingProfileId === handwriting.id) return order;
      const pending =
        handwriting.type === HandwritingProfileType.CUSTOM &&
        handwriting.preparation?.status !==
          HandwritingPreparationStatus.COMPLETED;
      await this.updateSelection(transaction, order, {
        handwritingProfileId: handwriting.id,
        // «пропись» depends on the handwriting: a new one starts as print
        writingStyle: WritingStyle.PRINT,
        productionHoldReason: pending
          ? ProductionHoldReason.HANDWRITING_NOT_READY
          : null,
        productionHoldAt: pending ? new Date() : null,
      });
      await transaction.orderEvent.create({
        data: {
          orderId,
          type: 'ORDER_HANDWRITING_SELECTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: { handwritingProfileId: handwriting.id, pending },
        },
      });
      return transaction.order.findUniqueOrThrow({ where: { id: orderId } });
    });
  }

  /**
   * True when «пропись» can be offered: the client's own ready handwriting
   * whose active asset has the joined form of every Russian/Kyrgyz letter.
   * System handwriting never supports it.
   */
  async supportsCursive(
    user: User,
    handwritingProfileId: string,
    database: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<boolean> {
    const asset = await database.handwritingAsset.findFirst({
      where: {
        profileId: handwritingProfileId,
        status: HandwritingAssetStatus.ACTIVE,
        profile: {
          type: HandwritingProfileType.CUSTOM,
          ownerId: user.id,
          status: HandwritingProfileStatus.ACTIVE,
        },
      },
      orderBy: { version: 'desc' },
      select: { data: true },
    });
    if (asset === null) return false;
    try {
      return assetSupportsCursive(parseHandwritingAsset(asset.data));
    } catch {
      return false;
    }
  }

  /**
   * Print or «пропись». The price comes from the tariffs only, so the choice
   * does not touch pricing.
   */
  async selectWritingStyle(
    user: User,
    orderId: string,
    writingStyle: WritingStyle,
    idempotencyKey: string,
  ): Promise<Order> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      assertOrderMutable(order.status);
      if (order.writingStyle === writingStyle) return order;
      if (
        writingStyle === WritingStyle.CURSIVE &&
        (order.handwritingProfileId === null ||
          !(await this.supportsCursive(
            user,
            order.handwritingProfileId,
            transaction,
          )))
      ) {
        throw new ConflictException('CURSIVE_NOT_AVAILABLE');
      }
      const updated = await transaction.order.updateMany({
        where: { id: order.id, version: order.version },
        data: { writingStyle, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new ConflictException('Order was changed');
      await transaction.orderEvent.create({
        data: {
          orderId,
          type: 'ORDER_WRITING_STYLE_SELECTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: { writingStyle },
        },
      });
      return transaction.order.findUniqueOrThrow({ where: { id: orderId } });
    });
  }

  async selectPricingCatalog(
    user: User,
    orderId: string,
    input: PricingCatalogSelection,
    idempotencyKey: string,
  ): Promise<Order> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      assertOrderMutable(order.status);
      await this.assertNoIssuedInvoice(transaction, order.id);
      const [tariff, handwriting, media] = await Promise.all([
        transaction.tariffVersion.findFirst({
          where: {
            id: input.tariffVersionId,
            tariff: { isActive: true },
            validFrom: { lte: new Date() },
            OR: [{ validTo: null }, { validTo: { gt: new Date() } }],
          },
        }),
        transaction.handwritingProfile.findFirst({
          where: {
            id: input.handwritingProfileId,
            OR: [
              {
                type: HandwritingProfileType.PRESET,
                ownerId: null,
                systemCode: { in: SYSTEM_HANDWRITING_CODES },
                status: HandwritingProfileStatus.ACTIVE,
                assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
              },
              {
                type: HandwritingProfileType.CUSTOM,
                ownerId: user.id,
                status: {
                  in: [
                    HandwritingProfileStatus.DRAFT,
                    HandwritingProfileStatus.ACTIVE,
                  ],
                },
                OR: [
                  {
                    preparation: {
                      is: { status: HandwritingPreparationStatus.COMPLETED },
                    },
                    assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
                  },
                  {
                    preparation: {
                      is: {
                        status: {
                          in: [
                            HandwritingPreparationStatus.AWAITING_OPERATOR_TTF,
                            HandwritingPreparationStatus.AWAITING_OPERATOR_REVIEW,
                          ],
                        },
                        sourceFiles: {
                          some: { kind: 'CLIENT_PDF', deletedAt: null },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
          include: { preparation: { select: { status: true } } },
        }),
        transaction.mediaType.findFirst({
          where: {
            id: input.mediaTypeId,
            isActive: true,
            kind: { not: null },
          },
        }),
      ]);
      if (tariff === null || handwriting === null || media === null) {
        throw new ConflictException('Catalog selection is unavailable');
      }
      if (
        order.tariffVersionId === tariff.id &&
        order.handwritingProfileId === handwriting.id &&
        order.mediaTypeId === media.id
      ) {
        return order;
      }
      const updated = await transaction.order.updateMany({
        where: { id: order.id, version: order.version },
        data: {
          tariffVersionId: tariff.id,
          handwritingProfileId: handwriting.id,
          mediaTypeId: media.id,
          status: OrderStatus.CONFIGURING,
          productionHoldReason:
            handwriting.type === HandwritingProfileType.CUSTOM &&
            handwriting.preparation?.status !==
              HandwritingPreparationStatus.COMPLETED
              ? ProductionHoldReason.HANDWRITING_NOT_READY
              : null,
          productionHoldAt:
            handwriting.type === HandwritingProfileType.CUSTOM &&
            handwriting.preparation?.status !==
              HandwritingPreparationStatus.COMPLETED
              ? new Date()
              : null,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new ConflictException('Order was changed');
      await this.invalidatePricing(transaction, order.id);
      await this.invalidateCapacity(transaction, order.id);
      await transaction.orderEvent.create({
        data: {
          orderId: order.id,
          type: 'PRICING_CATALOG_SELECTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: {
            tariffVersionId: tariff.id,
            handwritingProfileId: handwriting.id,
            mediaTypeId: media.id,
          },
        },
      });
      return transaction.order.findUniqueOrThrow({ where: { id: order.id } });
    });
  }

  async selectTool(
    user: User,
    orderId: string,
    input: ToolSelectionInput,
    idempotencyKey: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
      });
      this.assertOwned(order, user.id);
      assertOrderMutable(order.status);
      await this.assertNoIssuedInvoice(transaction, order.id);
      const analysis = await transaction.documentAnalysis.findFirst({
        where: {
          id: input.analysisId,
          orderId,
          status: DocumentAnalysisStatus.COMPLETED,
          orderFile: { isCurrent: true },
        },
      });
      if (analysis === null)
        throw new ConflictException('Analysis is not current');
      const summary = analysis.contentSummary;
      const categories: unknown[] | null =
        typeof summary === 'object' &&
        summary !== null &&
        !Array.isArray(summary) &&
        Array.isArray((summary as Record<string, unknown>).contentCategories)
          ? ((summary as Record<string, unknown>)
              .contentCategories as unknown[])
          : null;
      if (categories === null || !categories.includes(input.category)) {
        throw new ConflictException(
          'Content category is not confirmed by analysis',
        );
      }
      const tool = await transaction.tool.findFirst({
        where: { id: input.toolId, isActive: true },
      });
      if (tool === null) throw new ConflictException('Tool is unavailable');
      const current = await transaction.orderToolSelection.findUnique({
        where: {
          orderId_analysisId_category: {
            orderId,
            analysisId: analysis.id,
            category: input.category,
          },
        },
      });
      if (current?.toolId === tool.id) return;
      await transaction.orderToolSelection.upsert({
        where: {
          orderId_analysisId_category: {
            orderId,
            analysisId: analysis.id,
            category: input.category,
          },
        },
        create: {
          orderId,
          analysisId: analysis.id,
          category: input.category,
          toolId: tool.id,
        },
        update: { toolId: tool.id },
      });
      const updated = await transaction.order.updateMany({
        where: { id: order.id, version: order.version },
        data: { status: OrderStatus.CONFIGURING, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new ConflictException('Order was changed');
      await this.invalidatePricing(transaction, order.id);
      await transaction.orderEvent.create({
        data: {
          orderId,
          type: 'ORDER_TOOL_SELECTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          idempotencyKey,
          metadata: {
            analysisId: analysis.id,
            category: input.category,
            toolId: tool.id,
          },
        },
      });
    });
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

  private async invalidatePricing(
    transaction: Prisma.TransactionClient,
    orderId: string,
  ): Promise<void> {
    const now = new Date();
    await transaction.priceQuote.updateMany({
      where: {
        orderId,
        status: { in: ['CALCULATED', 'REQUIRES_REVIEW', 'OFFERED'] },
      },
      data: { status: 'SUPERSEDED' },
    });
    await transaction.invoice.updateMany({
      where: { orderId, status: 'DRAFT' },
      data: { status: 'CANCELLED', cancelledAt: now },
    });
  }

  private async invalidateCapacity(
    transaction: Prisma.TransactionClient,
    orderId: string,
  ): Promise<void> {
    await transaction.capacityReservation.updateMany({
      where: { orderId, status: 'HELD' },
      data: { status: 'RELEASED' },
    });
    await transaction.capacityReviewRequest.updateMany({
      where: { orderId, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
  }

  private async updateSelection(
    transaction: Prisma.TransactionClient,
    order: Order,
    data: Prisma.OrderUncheckedUpdateManyInput,
  ): Promise<void> {
    const updated = await transaction.order.updateMany({
      where: { id: order.id, version: order.version },
      data: {
        ...data,
        status: OrderStatus.CONFIGURING,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new ConflictException('Order was changed');
    await this.invalidatePricing(transaction, order.id);
    await this.invalidateCapacity(transaction, order.id);
  }

  private async assertNoIssuedInvoice(
    transaction: Prisma.TransactionClient,
    orderId: string,
  ): Promise<void> {
    const issuedInvoice = await transaction.invoice.findFirst({
      where: { orderId, status: 'ISSUED' },
      select: { id: true },
    });
    if (issuedInvoice !== null) {
      throw new ConflictException('Issued invoice must be replaced or expire');
    }
  }
}
