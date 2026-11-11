import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  ContentCategory,
  DrawingComplexity,
  DrawingType,
  PricingConfigurationStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  canonicalJson,
  checksum,
  validatePricingRules,
} from './pricing-rules.js';

type MutableRules = Record<string, unknown>;

@Injectable()
export class PricingConfigurationService {
  constructor(private readonly prisma: PrismaService) {}

  async createDraft(actor: User) {
    this.assertAdmin(actor);
    return this.prisma.$transaction(
      async (transaction) => {
        const existing =
          await transaction.pricingConfigurationVersion.findFirst({
            where: { status: PricingConfigurationStatus.DRAFT },
            orderBy: { version: 'desc' },
          });
        if (existing !== null) return existing;
        const latest = await transaction.pricingConfigurationVersion.findFirst({
          where: { status: PricingConfigurationStatus.PUBLISHED },
          orderBy: { version: 'desc' },
        });
        const highest = await transaction.pricingConfigurationVersion.aggregate(
          {
            _max: { version: true },
          },
        );
        const rules: MutableRules = latest
          ? (structuredClone(latest.rules) as MutableRules)
          : { schemaVersion: 1, tariffPricesByVersion: {} };
        const draft = await transaction.pricingConfigurationVersion.create({
          data: {
            version: (highest._max.version ?? 0) + 1,
            rules: rules as Prisma.InputJsonValue,
            checksum: checksum(rules),
            createdByUserId: actor.id,
          },
        });
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: actor.id,
            action: 'PRICING_DRAFT_CREATED',
            entityType: 'PricingConfigurationVersion',
            entityId: draft.id,
            metadata: { version: draft.version },
          },
        });
        return draft;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  setTariffPrice(
    actor: User,
    draftId: string,
    tariffVersionId: string,
    priceKgs: string,
  ) {
    return this.updateDraft(actor, draftId, async (rules) => {
      const tariff = await this.prisma.tariffVersion.findUnique({
        where: { id: tariffVersionId },
      });
      if (tariff === null)
        throw new NotFoundException('Tariff version not found');
      const normalized = this.money(priceKgs);
      if (!tariff.pricePerPageKgs.equals(normalized)) {
        throw new ConflictException(
          'Price must match the immutable tariff version',
        );
      }
      const prices = this.ruleMap(rules.tariffPricesByVersion);
      prices[tariffVersionId] = normalized;
      rules.tariffPricesByVersion = prices;
    });
  }

  async addTariffVersion(
    actor: User,
    draftId: string,
    tariffVersionId: string,
  ) {
    this.assertAdmin(actor);
    const tariff = await this.prisma.tariffVersion.findFirst({
      where: {
        id: tariffVersionId,
        tariff: { isActive: true },
        validTo: null,
      },
    });
    if (tariff === null) {
      throw new NotFoundException('Active tariff version not found');
    }
    return this.setTariffPrice(
      actor,
      draftId,
      tariff.id,
      tariff.pricePerPageKgs.toString(),
    );
  }

  setQuoteValidityMinutes(actor: User, draftId: string, minutes: number) {
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 43_200) {
      throw new BadRequestException('Quote validity is invalid');
    }
    return this.updateDraft(actor, draftId, (rules) => {
      rules.quoteValidityMinutes = minutes;
    });
  }

  setRoundingPolicy(
    actor: User,
    draftId: string,
    mode: 'HALF_UP' | 'UP',
    scale: 0 | 2,
  ) {
    return this.updateDraft(actor, draftId, (rules) => {
      rules.roundingPolicy = { mode, scale };
    });
  }

  async preview(draftId: string) {
    const draft = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { id: draftId, status: PricingConfigurationStatus.DRAFT },
    });
    if (draft === null) throw new NotFoundException('Pricing draft not found');
    const published = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
    });
    return {
      version: draft.version,
      checksum: draft.checksum,
      previousChecksum: published?.checksum ?? null,
      changed:
        canonicalJson(draft.rules) !== canonicalJson(published?.rules ?? null),
      rules: draft.rules,
    };
  }

  async validateDraft(draftId: string) {
    const draft = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { id: draftId, status: PricingConfigurationStatus.DRAFT },
    });
    if (draft === null) throw new NotFoundException('Pricing draft not found');
    const rules = validatePricingRules(draft.rules);
    const tariffIds = Object.keys(rules.tariffPricesByVersion);
    const tariffs = await this.prisma.tariffVersion.findMany({
      where: { id: { in: tariffIds } },
    });
    if (tariffs.length !== tariffIds.length) {
      throw new BadRequestException(
        'Pricing references unknown tariff versions',
      );
    }
    for (const tariff of tariffs) {
      const configured = rules.tariffPricesByVersion[tariff.id];
      if (
        configured === undefined ||
        !tariff.pricePerPageKgs.equals(configured)
      ) {
        throw new BadRequestException(
          'Tariff prices do not match catalog versions',
        );
      }
    }
    await this.assertCatalogReferences(rules);
    return { rules, checksum: checksum(rules) };
  }

  async publish(actor: User, draftId: string, confirmedChecksum: string) {
    this.assertAdmin(actor);
    const current = await this.prisma.pricingConfigurationVersion.findUnique({
      where: { id: draftId },
    });
    if (current?.status === PricingConfigurationStatus.PUBLISHED)
      return current;
    if (current?.status !== PricingConfigurationStatus.DRAFT) {
      throw new NotFoundException('Pricing draft not found');
    }
    const validated = await this.validateDraft(draftId);
    if (validated.checksum !== confirmedChecksum) {
      throw new ConflictException('Pricing draft changed after confirmation');
    }
    return this.prisma.$transaction(
      async (transaction) => {
        const draft = await transaction.pricingConfigurationVersion.findFirst({
          where: {
            id: draftId,
            status: PricingConfigurationStatus.DRAFT,
            checksum: confirmedChecksum,
          },
        });
        if (draft === null) {
          const already =
            await transaction.pricingConfigurationVersion.findUnique({
              where: { id: draftId },
            });
          if (already?.status === PricingConfigurationStatus.PUBLISHED)
            return already;
          throw new ConflictException('Pricing draft is stale');
        }
        const now = new Date();
        await transaction.pricingConfigurationVersion.updateMany({
          where: { status: PricingConfigurationStatus.PUBLISHED },
          data: { status: PricingConfigurationStatus.RETIRED },
        });
        const published = await transaction.pricingConfigurationVersion.update({
          where: { id: draft.id },
          data: {
            status: PricingConfigurationStatus.PUBLISHED,
            publishedByUserId: actor.id,
            publishedAt: now,
          },
        });
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: actor.id,
            action: 'PRICING_PUBLISHED',
            entityType: 'PricingConfigurationVersion',
            entityId: published.id,
            metadata: {
              version: published.version,
              checksum: published.checksum,
            },
          },
        });
        return published;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private async updateDraft(
    actor: User,
    draftId: string,
    mutate: (rules: MutableRules) => void | Promise<void>,
  ) {
    this.assertAdmin(actor);
    const draft = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { id: draftId, status: PricingConfigurationStatus.DRAFT },
    });
    if (draft === null) throw new NotFoundException('Pricing draft not found');
    const rules = structuredClone(draft.rules) as MutableRules;
    await mutate(rules);
    const nextChecksum = checksum(rules);
    const updated = await this.prisma.pricingConfigurationVersion.updateMany({
      where: {
        id: draft.id,
        status: PricingConfigurationStatus.DRAFT,
        checksum: draft.checksum,
      },
      data: { rules: rules as Prisma.InputJsonValue, checksum: nextChecksum },
    });
    if (updated.count !== 1)
      throw new ConflictException('Pricing draft was changed');
    return this.prisma.pricingConfigurationVersion.findUniqueOrThrow({
      where: { id: draft.id },
    });
  }

  private money(value: string): string {
    if (!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/u.test(value)) {
      throw new BadRequestException('Money value is invalid');
    }
    return new Prisma.Decimal(value).toString();
  }

  private ruleMap(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : {};
  }

  private async assertCatalogReferences(
    rules: ReturnType<typeof validatePricingRules>,
  ): Promise<void> {
    const drawingKeys = Object.keys(
      rules.drawingPricesByTypeAndComplexity ?? {},
    );
    const validDrawingKeys = new Set(
      Object.values(DrawingType).flatMap((type) =>
        Object.values(DrawingComplexity).map(
          (complexity) => `${type}:${complexity}`,
        ),
      ),
    );
    if (drawingKeys.some((key) => !validDrawingKeys.has(key))) {
      throw new BadRequestException(
        'Pricing references an unknown drawing rule',
      );
    }

    const toolKeys = Object.keys(rules.toolChargesByToolAndCategory ?? {});
    const validCategories = new Set<string>(Object.values(ContentCategory));
    const toolIds = new Set<string>();
    for (const key of toolKeys) {
      const separator = key.lastIndexOf(':');
      const toolId = key.slice(0, separator);
      const category = key.slice(separator + 1);
      if (separator < 1 || !validCategories.has(category)) {
        throw new BadRequestException(
          'Pricing references an unknown tool category',
        );
      }
      toolIds.add(toolId);
    }
    if (
      (await this.prisma.tool.count({
        where: { id: { in: [...toolIds] } },
      })) !== toolIds.size
    ) {
      throw new BadRequestException('Pricing references an unknown tool');
    }

    const mediaIds = Object.keys(rules.mediaPrices ?? {});
    if (
      (await this.prisma.mediaType.count({
        where: { id: { in: mediaIds } },
      })) !== mediaIds.length
    ) {
      throw new BadRequestException('Pricing references an unknown media type');
    }
    const handwritingIds = [
      ...new Set([
        ...Object.keys(rules.handwritingCoefficients ?? {}),
        ...Object.keys(rules.customHandwritingSetupPrices ?? {}),
      ]),
    ];
    if (
      (await this.prisma.handwritingProfile.count({
        where: { id: { in: handwritingIds } },
      })) !== handwritingIds.length
    ) {
      throw new BadRequestException(
        'Pricing references an unknown handwriting profile',
      );
    }
  }

  private assertAdmin(actor: User): void {
    if (actor.role !== UserRole.ADMIN || actor.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
