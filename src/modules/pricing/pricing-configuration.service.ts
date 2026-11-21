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
  HandwritingAssetStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  PricingConfigurationStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  CUSTOM_HANDWRITING_PRICING_KEY,
  SYSTEM_HANDWRITING_CODES,
  SYSTEM_HANDWRITING_PROFILES,
} from '../catalog/system-handwriting.js';
import {
  canonicalJson,
  checksum,
  validatePricingRules,
} from './pricing-rules.js';
import {
  isTariffPricingSchema,
  PRICING_EXPRESS_SCHEMA_VERSION,
} from './pricing.types.js';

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
    return this.updateDraft(
      actor,
      draftId,
      'PRICING_TARIFF_RULE_CHANGED',
      async (rules) => {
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
      },
      { tariffVersionId },
    );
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
        OR: [{ validTo: null }, { validTo: { gt: new Date() } }],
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

  removeTariffVersion(actor: User, draftId: string, tariffVersionId: string) {
    return this.updateDraft(
      actor,
      draftId,
      'PRICING_TARIFF_RULE_REMOVED',
      (rules) => {
        const prices = this.ruleMap(rules.tariffPricesByVersion);
        delete prices[tariffVersionId];
        rules.tariffPricesByVersion = prices;
      },
      { tariffVersionId },
    );
  }

  setQuoteValidityMinutes(actor: User, draftId: string, minutes: number) {
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 43_200) {
      throw new BadRequestException('Quote validity is invalid');
    }
    return this.updateDraft(
      actor,
      draftId,
      'PRICING_VALIDITY_CHANGED',
      (rules) => {
        rules.quoteValidityMinutes = minutes;
      },
      { minutes },
    );
  }

  setUrgencyCoefficient(
    actor: User,
    draftId: string,
    urgency: 'STANDARD' | 'EXPRESS',
    coefficient: string,
  ) {
    const normalized = this.coefficient(coefficient);
    if (urgency === 'STANDARD' && !new Prisma.Decimal(normalized).equals(1)) {
      throw new BadRequestException(
        'STANDARD urgency coefficient must equal 1',
      );
    }
    return this.updateDraft(
      actor,
      draftId,
      'PRICING_URGENCY_COEFFICIENT_CHANGED',
      (rules) => {
        const coefficients = this.ruleMap(rules.urgencyCoefficients);
        coefficients.STANDARD =
          urgency === 'STANDARD' ? normalized : (coefficients.STANDARD ?? '1');
        coefficients[urgency] = normalized;
        rules.urgencyCoefficients = coefficients;
        // v3 is Standard-only and cannot carry Express: moving the draft to
        // v4 keeps the v3 tariff structure and adds the new coefficient.
        if (isTariffPricingSchema(rules.schemaVersion)) {
          if (coefficients.EXPRESS !== undefined) {
            rules.schemaVersion = PRICING_EXPRESS_SCHEMA_VERSION;
          }
        } else {
          rules.schemaVersion = 2;
        }
      },
      { urgency, coefficient: normalized },
    );
  }

  setRoundingPolicy(
    actor: User,
    draftId: string,
    mode: 'HALF_UP' | 'UP',
    scale: 0 | 2,
  ) {
    return this.updateDraft(
      actor,
      draftId,
      'PRICING_ROUNDING_CHANGED',
      (rules) => {
        rules.roundingPolicy = { mode, scale };
      },
      { mode, scale },
    );
  }

  async setDrawingPrice(
    actor: User,
    draftId: string,
    type: DrawingType,
    complexity: DrawingComplexity,
    amountKgs: string | null,
  ) {
    return this.setMappedRule(
      actor,
      draftId,
      'drawingPricesByTypeAndComplexity',
      `${type}:${complexity}`,
      amountKgs,
      'PRICING_DRAWING_RULE_CHANGED',
    );
  }

  async setToolCharge(
    actor: User,
    draftId: string,
    toolId: string,
    category: ContentCategory,
    amountKgs: string | null,
  ) {
    if (
      amountKgs !== null &&
      (await this.prisma.tool.count({
        where: { id: toolId },
      })) !== 1
    ) {
      throw new NotFoundException('Tool not found');
    }
    return this.setMappedRule(
      actor,
      draftId,
      'toolChargesByToolAndCategory',
      `${toolId}:${category}`,
      amountKgs,
      'PRICING_TOOL_RULE_CHANGED',
    );
  }

  async setToolCharges(
    actor: User,
    draftId: string,
    toolId: string,
    charges: Partial<Record<ContentCategory, string>>,
    operationId?: string,
  ) {
    if ((await this.prisma.tool.count({ where: { id: toolId } })) !== 1) {
      throw new NotFoundException('Tool not found');
    }
    const entries = Object.entries(charges) as Array<[ContentCategory, string]>;
    if (entries.length === 0) {
      throw new BadRequestException('Tool charges are empty');
    }
    const validCategories = new Set<string>(Object.values(ContentCategory));
    if (entries.some(([category]) => !validCategories.has(category))) {
      throw new BadRequestException('Tool category is invalid');
    }
    const normalized = Object.fromEntries(
      entries.map(([category, value]) => [category, this.surcharge(value)]),
    );
    return this.updateDraft(
      actor,
      draftId,
      'PRICING_TOOL_RULES_CHANGED',
      (rules) => {
        const map = this.ruleMap(rules.toolChargesByToolAndCategory);
        for (const [category, value] of Object.entries(normalized)) {
          map[`${toolId}:${category}`] = value;
        }
        rules.toolChargesByToolAndCategory = map;
      },
      {
        toolId,
        categories: entries.map(([category]) => category).join(','),
        ...(operationId === undefined ? {} : { operationId }),
      },
    );
  }

  async setMediaPrice(
    actor: User,
    draftId: string,
    mediaTypeId: string,
    amountKgs: string | null,
    operationId?: string,
  ) {
    if (
      amountKgs !== null &&
      (await this.prisma.mediaType.count({
        where: { id: mediaTypeId },
      })) !== 1
    ) {
      throw new NotFoundException('Media type not found');
    }
    return this.setMappedRule(
      actor,
      draftId,
      'mediaPrices',
      mediaTypeId,
      amountKgs,
      'PRICING_MEDIA_RULE_CHANGED',
      false,
      operationId === undefined ? {} : { operationId },
    );
  }

  async setHandwritingCoefficient(
    actor: User,
    draftId: string,
    profileId: string,
    coefficient: string | null,
  ) {
    await this.assertActiveHandwriting(profileId, coefficient);
    const normalized =
      coefficient === null ? null : this.coefficient(coefficient);
    return this.setMappedRule(
      actor,
      draftId,
      'handwritingCoefficients',
      profileId,
      normalized,
      'PRICING_HANDWRITING_COEFFICIENT_CHANGED',
      true,
    );
  }

  async setCustomHandwritingSetupPrice(
    actor: User,
    draftId: string,
    profileId: string,
    amountKgs: string | null,
  ) {
    if (
      amountKgs !== null &&
      profileId !== CUSTOM_HANDWRITING_PRICING_KEY &&
      (await this.prisma.handwritingProfile.count({
        where: { id: profileId, type: 'CUSTOM', status: 'ACTIVE' },
      })) !== 1
    ) {
      throw new NotFoundException('Active custom handwriting not found');
    }
    return this.setMappedRule(
      actor,
      draftId,
      'customHandwritingSetupPrices',
      profileId,
      amountKgs,
      'PRICING_HANDWRITING_SETUP_CHANGED',
    );
  }

  async preview(draftId: string) {
    const draft = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { id: draftId, status: PricingConfigurationStatus.DRAFT },
    });
    if (draft === null) throw new NotFoundException('Pricing draft not found');
    const published = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      orderBy: { version: 'desc' },
    });
    const draftRules = this.ruleMap(draft.rules);
    const publishedRules = this.ruleMap(published?.rules);
    const changedSections = [
      ...new Set([...Object.keys(draftRules), ...Object.keys(publishedRules)]),
    ].filter(
      (key) =>
        canonicalJson(draftRules[key] ?? null) !==
        canonicalJson(publishedRules[key] ?? null),
    );
    return {
      version: draft.version,
      checksum: draft.checksum,
      previousChecksum: published?.checksum ?? null,
      changed:
        canonicalJson(draft.rules) !== canonicalJson(published?.rules ?? null),
      changedSections,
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
      include: { tariff: true },
    });
    if (tariffs.length !== tariffIds.length) {
      throw new BadRequestException(
        'Pricing references unknown tariff versions',
      );
    }
    for (const tariff of tariffs) {
      if (!tariff.tariff.isActive) {
        throw new BadRequestException('Pricing references an inactive tariff');
      }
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
    await this.validateCatalogReferences(rules);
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
    auditAction: string,
    mutate: (rules: MutableRules) => void | Promise<void>,
    auditMetadata: Record<string, string | number> = {},
  ) {
    this.assertAdmin(actor);
    const draft = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { id: draftId, status: PricingConfigurationStatus.DRAFT },
    });
    if (draft === null) throw new NotFoundException('Pricing draft not found');
    const rules = structuredClone(draft.rules) as MutableRules;
    await mutate(rules);
    const nextChecksum = checksum(rules);
    await this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.pricingConfigurationVersion.updateMany({
        where: {
          id: draft.id,
          status: PricingConfigurationStatus.DRAFT,
          checksum: draft.checksum,
        },
        data: { rules: rules as Prisma.InputJsonValue, checksum: nextChecksum },
      });
      if (updated.count !== 1)
        throw new ConflictException('Pricing draft was changed');
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: auditAction,
          entityType: 'PricingConfigurationVersion',
          entityId: draft.id,
          metadata: auditMetadata,
        },
      });
    });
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

  private coefficient(value: string): string {
    if (!/^(?:1|[2-9]\d{0,7}|1\d{1,7})(?:\.\d{1,4})?$/u.test(value)) {
      throw new BadRequestException('Coefficient must be at least 1');
    }
    return new Prisma.Decimal(value).toString();
  }

  private surcharge(value: string): string {
    const normalized = this.money(value);
    if (new Prisma.Decimal(normalized).gt('1000000')) {
      throw new BadRequestException('Surcharge exceeds 1000000 KGS');
    }
    return normalized;
  }

  private async setMappedRule(
    actor: User,
    draftId: string,
    mapName:
      | 'drawingPricesByTypeAndComplexity'
      | 'toolChargesByToolAndCategory'
      | 'mediaPrices'
      | 'handwritingCoefficients'
      | 'customHandwritingSetupPrices',
    key: string,
    value: string | null,
    auditAction: string,
    normalized = false,
    auditMetadata: Record<string, string | number> = {},
  ) {
    return this.updateDraft(
      actor,
      draftId,
      auditAction,
      (rules) => {
        const map = this.ruleMap(rules[mapName]);
        if (value === null) delete map[key];
        else map[key] = normalized ? value : this.surcharge(value);
        rules[mapName] = map;
      },
      {
        rule: key,
        operation: value === null ? 'removed' : 'set',
        ...auditMetadata,
      },
    );
  }

  private async assertActiveHandwriting(
    profileId: string,
    value: string | null,
  ): Promise<void> {
    if (profileId === CUSTOM_HANDWRITING_PRICING_KEY) return;
    if (
      value !== null &&
      (await this.prisma.handwritingProfile.count({
        where: { id: profileId, status: 'ACTIVE' },
      })) !== 1
    ) {
      throw new NotFoundException('Active handwriting profile not found');
    }
  }

  private ruleMap(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : {};
  }

  async validateCatalogReferences(
    rules: ReturnType<typeof validatePricingRules>,
    database: Prisma.TransactionClient | PrismaService = this.prisma,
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
    if (
      rules.drawingPricesByTypeAndComplexity !== undefined &&
      [...validDrawingKeys].some(
        (key) => rules.drawingPricesByTypeAndComplexity?.[key] === undefined,
      )
    ) {
      throw new BadRequestException('Drawing pricing matrix is incomplete');
    }
    if (rules.drawingPricePerExtraByTariffVersion !== undefined) {
      const tariffVersionIds = Object.keys(
        rules.drawingPricePerExtraByTariffVersion,
      );
      if (
        (await database.tariffVersion.count({
          where: { id: { in: tariffVersionIds }, tariff: { isActive: true } },
        })) !== tariffVersionIds.length
      ) {
        throw new BadRequestException(
          'Drawing pricing references an unknown tariff version',
        );
      }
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
      (await database.tool.count({
        where: { id: { in: [...toolIds] }, isActive: true },
      })) !== toolIds.size
    ) {
      throw new BadRequestException('Pricing references an unknown tool');
    }

    const mediaIds = Object.keys(rules.mediaPrices ?? {});
    if (
      (await database.mediaType.count({
        where: { id: { in: mediaIds }, isActive: true, kind: { not: null } },
      })) !== mediaIds.length
    ) {
      throw new BadRequestException('Pricing references an unknown media type');
    }
    const handwritingIds = [
      ...new Set([
        ...Object.keys(rules.handwritingCoefficients ?? {}),
        ...Object.keys(rules.customHandwritingSetupPrices ?? {}),
      ]),
    ].filter((id) => id !== CUSTOM_HANDWRITING_PRICING_KEY);
    if (
      (await database.handwritingProfile.count({
        where: {
          id: { in: handwritingIds },
          status: HandwritingProfileStatus.ACTIVE,
          assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
        },
      })) !== handwritingIds.length
    ) {
      throw new BadRequestException(
        'Pricing references an unknown handwriting profile',
      );
    }

    const systemProfiles = await database.handwritingProfile.findMany({
      where: {
        type: HandwritingProfileType.PRESET,
        ownerId: null,
        systemCode: { in: SYSTEM_HANDWRITING_CODES },
        status: HandwritingProfileStatus.ACTIVE,
        assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
      },
      select: { id: true, systemCode: true },
    });
    const systemProfileByCode = new Map(
      systemProfiles.map((profile) => [profile.systemCode, profile]),
    );
    if (
      SYSTEM_HANDWRITING_PROFILES.some(
        ({ code }) => !systemProfileByCode.has(code),
      )
    ) {
      throw new BadRequestException(
        'System handwriting profiles are incomplete',
      );
    }
    if (
      SYSTEM_HANDWRITING_PROFILES.some(({ code }) => {
        const profile = systemProfileByCode.get(code);
        return (
          profile === undefined ||
          rules.handwritingCoefficients?.[profile.id] === undefined
        );
      })
    ) {
      throw new BadRequestException(
        'System handwriting pricing rule is missing',
      );
    }
  }

  private assertAdmin(actor: User): void {
    if (actor.role !== UserRole.ADMIN || actor.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
