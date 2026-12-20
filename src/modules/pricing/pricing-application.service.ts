import {
  blockingAnalysisWarnings,
  pageCountForMedia,
} from '../document-processing/paper-size.js';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  ContentCategory,
  DocumentAnalysisStatus,
  DrawingAssessmentStatus,
  DrawingComplexity,
  DrawingType,
  HandwritingAssetStatus,
  HandwritingPreparationStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  OrderActorKind,
  OrderStatus,
  OrderUrgency,
  PriceQuoteStatus,
  PricingConfigurationStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { isHandwritingOrderable } from '../handwriting/handwriting-preparation-state.js';
import { validatePricingRules } from './pricing-rules.js';
import { PricingService } from './pricing.service.js';
import type { PricingInput } from './pricing.types.js';
import { CUSTOM_HANDWRITING_PRICING_KEY } from '../catalog/system-handwriting.js';
import { HandwritingCoefficientService } from './handwriting-coefficient.service.js';

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function contentCategories(value: unknown): ContentCategory[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [];
  }
  const categories = (value as Record<string, unknown>).contentCategories;
  if (!Array.isArray(categories)) return [];
  const allowed = new Set<string>(Object.values(ContentCategory));
  if (
    categories.some(
      (category) => typeof category !== 'string' || !allowed.has(category),
    )
  ) {
    return [];
  }
  return [...new Set(categories as ContentCategory[])];
}

function isSerializationConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2034'
  );
}

function hasA3(value: unknown): boolean {
  return array(value).some(
    (paper) =>
      typeof paper === 'object' &&
      paper !== null &&
      (paper as Record<string, unknown>).name === 'A3',
  );
}

@Injectable()
export class PricingApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly handwritingCoefficients: HandwritingCoefficientService,
  ) {}

  async createQuote(user: User, orderId: string, calculatedAt = new Date()) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        tariffVersion: { include: { tariff: true } },
        handwritingProfile: {
          include: {
            preparation: {
              select: {
                status: true,
                paidAt: true,
                sourceFiles: {
                  where: { kind: 'CLIENT_PDF', deletedAt: null },
                  select: { id: true },
                  take: 1,
                },
              },
            },
            assets: {
              where: { status: HandwritingAssetStatus.ACTIVE },
              select: { id: true },
              take: 1,
            },
          },
        },
        selectedMediaType: true,
        capacityReservations: {
          where: { status: 'HELD' },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        files: {
          where: { isCurrent: true },
          take: 1,
          include: {
            analyses: {
              where: { status: DocumentAnalysisStatus.COMPLETED },
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: {
                toolSelections: { include: { tool: true } },
                drawingAssessments: true,
              },
            },
          },
        },
      },
    });
    if (order === null) throw new NotFoundException('Order not found');
    if (order.userId !== user.id) {
      throw new ForbiddenException('Order access denied');
    }
    if (order.status !== OrderStatus.CONFIGURING) {
      throw new ConflictException('Order is not ready for pricing');
    }
    const analysis = order.files[0]?.analyses[0];
    if (
      analysis === undefined ||
      analysis.pageCount === null ||
      analysis.pageCount < 1
    ) {
      throw new ConflictException('Current document analysis is incomplete');
    }
    if (blockingAnalysisWarnings(analysis.warnings).length > 0) {
      throw new ConflictException('Document analysis has unresolved warnings');
    }
    if (
      hasA3(analysis.paperSizes) &&
      order.a3RiskAcceptedAnalysisId !== analysis.id
    ) {
      throw new ConflictException('A3 risk is not accepted for this analysis');
    }
    const categories = contentCategories(analysis.contentSummary);
    if (categories.length === 0) {
      throw new ConflictException(
        'Analysis does not contain confirmed pricing content categories',
      );
    }
    if (
      order.tariffVersion === null ||
      !order.tariffVersion.tariff.isActive ||
      order.tariffVersion.validFrom > calculatedAt ||
      (order.tariffVersion.validTo !== null &&
        order.tariffVersion.validTo <= calculatedAt)
    ) {
      throw new ConflictException('ORDER_TARIFF_UNAVAILABLE');
    }
    const handwriting = order.handwritingProfile;
    const customReady =
      handwriting?.type === HandwritingProfileType.CUSTOM &&
      handwriting.ownerId === user.id &&
      handwriting.status === HandwritingProfileStatus.ACTIVE &&
      handwriting.preparation?.status ===
        HandwritingPreparationStatus.COMPLETED &&
      handwriting.assets.length > 0;
    const customPriceEligible =
      handwriting?.type === HandwritingProfileType.CUSTOM &&
      handwriting.ownerId === user.id &&
      handwriting.status !== HandwritingProfileStatus.INACTIVE &&
      handwriting.preparation !== null &&
      // Setup is paid together with the first order: AWAITING_PAYMENT (the
      // prechecked template is in) is orderable; generation states are
      // orderable only when the setup was already paid by another invoice.
      isHandwritingOrderable(handwriting.preparation) &&
      handwriting.preparation.sourceFiles.length > 0;
    if (
      handwriting === null ||
      (handwriting.type === HandwritingProfileType.CUSTOM &&
        !customReady &&
        !customPriceEligible) ||
      (handwriting.type === HandwritingProfileType.PRESET &&
        (handwriting.ownerId !== null ||
          handwriting.status !== HandwritingProfileStatus.ACTIVE ||
          handwriting.assets.length === 0))
    ) {
      throw new ConflictException('ORDER_HANDWRITING_UNAVAILABLE');
    }
    if (
      order.selectedMediaType?.isActive !== true ||
      order.selectedMediaType.kind === null
    ) {
      throw new ConflictException('ORDER_MEDIA_UNAVAILABLE');
    }
    if (order.urgency === null || order.requestedDeadline === null) {
      throw new ConflictException('ORDER_DEADLINE_REQUIRED');
    }
    const reservation = order.capacityReservations[0];
    if (
      reservation === undefined ||
      reservation.expiresAt <= calculatedAt ||
      reservation.urgency !== order.urgency ||
      reservation.requestedDeadline.getTime() !==
        order.requestedDeadline.getTime()
    ) {
      throw new ConflictException('CAPACITY_RESERVATION_EXPIRED');
    }
    if (
      order.urgency === OrderUrgency.EXPRESS &&
      !customReady &&
      handwriting.type === HandwritingProfileType.CUSTOM
    ) {
      throw new ConflictException('Express requires a ready handwriting asset');
    }
    const selectedCategories = new Set(
      analysis.toolSelections.map((selection) => selection.category),
    );
    if (
      categories.some((category) => !selectedCategories.has(category)) ||
      analysis.toolSelections.some(
        (selection) =>
          !categories.includes(selection.category) || !selection.tool.isActive,
      )
    ) {
      throw new ConflictException('ORDER_TOOLS_UNAVAILABLE');
    }
    const embeddedImages =
      typeof analysis.contentSummary === 'object' &&
      analysis.contentSummary !== null &&
      !Array.isArray(analysis.contentSummary) &&
      Number.isSafeInteger(
        (analysis.contentSummary as Record<string, unknown>).embeddedImages,
      )
        ? Number(
            (analysis.contentSummary as Record<string, unknown>).embeddedImages,
          )
        : 0;
    // Pictures are counted, not graded: the tariff includes some of them
    // and each one beyond costs its flat extra price. Recorded assessments
    // keep their type; pictures without one count as plain pictures.
    const recordedDrawings = analysis.drawingAssessments
      .filter(
        (assessment) => assessment.status === DrawingAssessmentStatus.CONFIRMED,
      )
      .slice(0, embeddedImages);
    const drawings = [
      ...recordedDrawings.map((drawing) => ({
        type: drawing.drawingType,
        complexity: drawing.complexity,
      })),
      ...Array.from(
        { length: embeddedImages - recordedDrawings.length },
        () => ({
          type: DrawingType.SKETCH,
          complexity: DrawingComplexity.SIMPLE,
        }),
      ),
    ];
    const configuration =
      await this.prisma.pricingConfigurationVersion.findFirst({
        where: { status: PricingConfigurationStatus.PUBLISHED },
      });
    if (configuration === null) {
      throw new ConflictException('PRICING_UNAVAILABLE');
    }
    const rules = validatePricingRules(configuration.rules);
    const urgencyCoefficient =
      rules.urgencyCoefficients?.[order.urgency] ??
      (order.urgency === OrderUrgency.STANDARD ? '1' : undefined);
    if (urgencyCoefficient === undefined) {
      throw new ConflictException('EXPRESS_PRICING_UNAVAILABLE');
    }
    const [customHandwritingSetupAlreadyPaid, completedPaidOrderCount] =
      await Promise.all([
        handwriting.type === HandwritingProfileType.CUSTOM
          ? handwriting.preparation?.paidAt != null ||
            // Fallback for data paid before preparation.paidAt existed.
            this.hasPaidCustomHandwritingSetup(user.id, handwriting.id)
          : false,
        this.prisma.order.count({
          where: {
            userId: user.id,
            invoices: {
              some: { status: 'PAID', kind: 'INITIAL' },
            },
          },
        }),
      ]);
    const customDefaultCoefficient =
      rules.handwritingCoefficients?.[CUSTOM_HANDWRITING_PRICING_KEY];
    const measuredHandwritingCoefficient =
      handwriting.type === HandwritingProfileType.CUSTOM &&
      handwriting.assets.length > 0 &&
      customDefaultCoefficient !== undefined &&
      rules.handwritingCoefficients?.[handwriting.id] === undefined
        ? await this.handwritingCoefficients.forProfile(
            handwriting.id,
            customDefaultCoefficient,
          )
        : undefined;
    const input: PricingInput = {
      orderId: order.id,
      userId: user.id,
      orderVersion: order.version,
      documentAnalysisId: analysis.id,
      documentAnalysisVersion: analysis.version,
      // A5 sheets and notebooks: pages of the 135 × 190 mm layout.
      pageCount:
        pageCountForMedia(analysis, order.selectedMediaType.metadata) ??
        analysis.pageCount,
      paperSizes: analysis.paperSizes,
      contentCategories: categories,
      drawings,
      tariffVersionId: order.tariffVersion.id,
      tariffDisplayName: order.tariffVersion.displayName,
      ...(order.tariffVersion.includedDrawingType === null
        ? {}
        : { includedDrawingType: order.tariffVersion.includedDrawingType }),
      includedDrawingCount: order.tariffVersion.includedDrawingCount,
      handwritingProfileId: handwriting.id,
      handwritingProfileName: handwriting.name,
      isCustomHandwriting: handwriting.type === HandwritingProfileType.CUSTOM,
      customHandwritingSetupAlreadyPaid,
      ...(measuredHandwritingCoefficient === undefined
        ? {}
        : { measuredHandwritingCoefficient }),
      toolSelections: analysis.toolSelections.map((selection) => ({
        category: selection.category,
        toolId: selection.toolId,
        toolDisplayName: selection.tool.displayName,
      })),
      mediaTypeId: order.selectedMediaType.id,
      mediaDisplayName: order.selectedMediaType.displayName,
      urgency: order.urgency,
      requestedDeadline: order.requestedDeadline.toISOString(),
      capacity: {
        reservationId: reservation.id,
        expectedCompletion: reservation.expectedCompletion.toISOString(),
        expiresAt: reservation.expiresAt.toISOString(),
        estimatorVersion: reservation.estimatorVersion,
        decision: 'FEASIBLE',
      },
      urgencyCoefficient,
      customerFacts: { completedPaidOrderCount },
      pricingConfigurationVersionId: configuration.id,
      calculatedAt: calculatedAt.toISOString(),
    };
    const result = this.pricing.calculate(input, rules);
    const tariffVersionId = order.tariffVersion.id;
    const expiresAt = new Date(
      calculatedAt.getTime() + rules.quoteValidityMinutes * 60_000,
    );

    const persistQuote = () =>
      this.prisma.$transaction(
        async (transaction) => {
          const current = await transaction.order.findFirst({
            where: {
              id: order.id,
              userId: user.id,
              status: OrderStatus.CONFIGURING,
              version: order.version,
              files: {
                some: {
                  isCurrent: true,
                  analyses: { some: { id: analysis.id } },
                },
              },
            },
          });
          if (current === null) throw new ConflictException('ORDER_CHANGED');
          const existing = await transaction.priceQuote.findFirst({
            where: {
              orderId: order.id,
              orderVersion: order.version,
              documentAnalysisId: analysis.id,
              pricingConfigurationVersionId: configuration.id,
              status: PriceQuoteStatus.OFFERED,
              expiresAt: { gt: calculatedAt },
            },
            orderBy: { createdAt: 'desc' },
          });
          if (existing !== null && existing.checksum === result.checksum) {
            return existing;
          }
          await transaction.priceQuote.updateMany({
            where: {
              orderId: order.id,
              status: {
                in: [
                  PriceQuoteStatus.CALCULATED,
                  PriceQuoteStatus.REQUIRES_REVIEW,
                  PriceQuoteStatus.OFFERED,
                ],
              },
            },
            data: { status: PriceQuoteStatus.SUPERSEDED },
          });
          const quote = await transaction.priceQuote.create({
            data: {
              orderId: order.id,
              orderVersion: order.version,
              documentAnalysisId: analysis.id,
              pricingConfigurationVersionId: configuration.id,
              tariffVersionId,
              status: PriceQuoteStatus.OFFERED,
              inputs: input as unknown as Prisma.InputJsonValue,
              breakdown: result as unknown as Prisma.InputJsonValue,
              subtotalKgs: new Prisma.Decimal(result.subtotalKgs),
              discountKgs: new Prisma.Decimal(result.discountKgs),
              totalKgs: new Prisma.Decimal(result.totalKgs),
              calculatedAt,
              offeredAt: calculatedAt,
              expiresAt,
              checksum: result.checksum,
            },
          });
          await transaction.orderEvent.create({
            data: {
              orderId: order.id,
              type: 'PRICE_QUOTE_OFFERED',
              actorKind: OrderActorKind.SYSTEM,
              metadata: {
                quoteId: quote.id,
                pricingVersion: configuration.version,
                checksum: quote.checksum,
              },
            },
          });
          return quote;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    // A serializable write conflict (P2034) is transient: the quote write is
    // idempotent (same version + checksum returns the existing quote), so it
    // is safe to retry instead of surfacing a raw Prisma error to the client.
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await persistQuote();
      } catch (error) {
        if (attempt >= 3 || !isSerializationConflict(error)) throw error;
      }
    }
  }

  private async hasPaidCustomHandwritingSetup(
    userId: string,
    profileId: string,
  ): Promise<boolean> {
    const invoices = await this.prisma.invoice.findMany({
      where: {
        status: 'PAID',
        order: { userId },
        priceSnapshot: {
          path: ['inputs', 'handwritingProfileId'],
          equals: profileId,
        },
      },
      select: { priceSnapshot: true },
    });
    return invoices.some(({ priceSnapshot }) => {
      const snapshot = this.record(priceSnapshot);
      const breakdown = this.record(snapshot?.breakdown);
      const lineItems = Array.isArray(breakdown?.lineItems)
        ? breakdown.lineItems
        : [];
      return lineItems.some((value) => {
        const item = this.record(value);
        return (
          item?.kind === 'HANDWRITING_SETUP' &&
          item.ruleCode === `handwriting-setup:${profileId}`
        );
      });
    });
  }

  private record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }
}
