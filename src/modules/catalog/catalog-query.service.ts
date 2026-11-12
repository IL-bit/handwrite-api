import { Injectable } from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import {
  ContentCategory,
  HandwritingAssetStatus,
  HandwritingPreparationStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  PricingConfigurationStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  SYSTEM_HANDWRITING_CODES,
  SYSTEM_HANDWRITING_PROFILES,
} from './system-handwriting.js';
import { CUSTOM_HANDWRITING_PRICING_KEY } from './system-handwriting.js';

export interface TariffVersionAvailability {
  tariffActive: boolean;
  effectiveNow: boolean;
  startsAt: Date;
  endsAt: Date | null;
  inDraftPricing: boolean;
  inPublishedPricing: boolean;
  availableToClient: boolean;
  unavailableReason: string | null;
}

@Injectable()
export class CatalogQueryService {
  constructor(private readonly prisma: PrismaService) {}

  listTariffs(at = new Date()) {
    return this.prisma.tariffVersion.findMany({
      where: {
        tariff: { isActive: true },
        validFrom: { lte: at },
        OR: [{ validTo: null }, { validTo: { gt: at } }],
      },
      include: { tariff: true },
      orderBy: [{ tariff: { code: 'asc' } }, { version: 'desc' }],
    });
  }

  async listPublishedTariffs(at = new Date()) {
    const pricing = await this.getPricingRuleMaps();
    const versionIds = [...pricing.publishedTariffVersionIds];
    if (versionIds.length === 0) return [];

    return this.prisma.tariffVersion.findMany({
      where: {
        id: { in: versionIds },
        tariff: { isActive: true },
        validFrom: { lte: at },
        OR: [{ validTo: null }, { validTo: { gt: at } }],
      },
      include: { tariff: true },
      orderBy: [{ tariff: { code: 'asc' } }, { version: 'desc' }],
    });
  }

  listAdminTariffs(page = 0) {
    return this.prisma.tariff.findMany({
      include: {
        versions: { orderBy: { version: 'desc' }, take: 1 },
      },
      orderBy: { code: 'asc' },
      skip: Math.max(0, page) * 8,
      take: 9,
    });
  }

  listPricingTariffVersions() {
    const now = new Date();
    return this.prisma.tariffVersion.findMany({
      where: {
        tariff: { isActive: true },
        OR: [{ validTo: null }, { validTo: { gt: now } }],
      },
      include: { tariff: true },
      orderBy: [{ tariff: { code: 'asc' } }, { version: 'desc' }],
      take: 20,
    });
  }

  getTariffVersionsByIds(ids: string[]) {
    return this.prisma.tariffVersion.findMany({
      where: { id: { in: ids } },
      include: { tariff: true },
      orderBy: [{ tariff: { code: 'asc' } }, { version: 'desc' }],
    });
  }

  getAdminTariff(tariffId: string) {
    return this.prisma.tariff.findUnique({
      where: { id: tariffId },
      include: {
        versions: { orderBy: { version: 'desc' }, take: 1 },
      },
    });
  }

  getAdminTariffVersion(id: string) {
    return this.prisma.tariffVersion.findUnique({
      where: { id },
      include: { tariff: true },
    });
  }

  async getTariffVersionAvailability(
    tariffId: string,
    at = new Date(),
  ): Promise<{
    tariff: Awaited<ReturnType<CatalogQueryService['getAdminTariff']>>;
    version:
      | NonNullable<
          Awaited<ReturnType<CatalogQueryService['getAdminTariff']>>
        >['versions'][number]
      | null;
    availability: TariffVersionAvailability | null;
  } | null> {
    const [tariff, pricing] = await Promise.all([
      this.prisma.tariff.findUnique({
        where: { id: tariffId },
        include: {
          versions: { orderBy: { version: 'desc' }, take: 1 },
        },
      }),
      this.getPricingRuleMaps(),
    ]);
    if (tariff === null) return null;
    const version = tariff.versions[0] ?? null;
    if (version === null) return { tariff, version, availability: null };
    const effectiveNow =
      version.validFrom <= at &&
      (version.validTo === null || version.validTo > at);
    const inDraftPricing = pricing.draftTariffVersionIds.has(version.id);
    const inPublishedPricing = pricing.publishedTariffVersionIds.has(
      version.id,
    );
    const availableToClient =
      tariff.isActive && effectiveNow && inPublishedPricing;
    let unavailableReason: string | null = null;
    if (!tariff.isActive) unavailableReason = 'сам тариф не активирован';
    else if (version.validFrom > at)
      unavailableReason = `версия начнёт действовать ${version.validFrom.toISOString()}`;
    else if (version.validTo !== null && version.validTo <= at)
      unavailableReason = 'срок действия версии завершён';
    else if (!inPublishedPricing)
      unavailableReason = 'версия отсутствует в опубликованном прайсе';
    return {
      tariff,
      version,
      availability: {
        tariffActive: tariff.isActive,
        effectiveNow,
        startsAt: version.validFrom,
        endsAt: version.validTo,
        inDraftPricing,
        inPublishedPricing,
        availableToClient,
        unavailableReason,
      },
    };
  }

  listTools() {
    return this.prisma.tool.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { displayName: 'asc' }],
    });
  }

  listAdminTools(page = 0) {
    return this.prisma.tool.findMany({
      orderBy: [{ sortOrder: 'asc' }, { displayName: 'asc' }],
      skip: Math.max(0, page) * 8,
      take: 9,
    });
  }

  getAdminTool(id: string) {
    return this.prisma.tool.findUnique({ where: { id } });
  }

  async listPricedTools(category: ContentCategory) {
    const [tools, pricing] = await Promise.all([
      this.listTools(),
      this.getPricingRuleMaps(),
    ]);
    return tools.filter((tool) =>
      pricing.toolCharges.has(`${tool.id}:${category}`),
    );
  }

  listMediaTypes() {
    return this.prisma.mediaType.findMany({
      where: { isActive: true },
      orderBy: { displayName: 'asc' },
    });
  }

  listAdminMediaTypes(page = 0) {
    return this.prisma.mediaType.findMany({
      orderBy: { displayName: 'asc' },
      skip: Math.max(0, page) * 8,
      take: 9,
    });
  }

  getAdminMediaType(id: string) {
    return this.prisma.mediaType.findUnique({ where: { id } });
  }

  async listPricedMediaTypes() {
    const [media, pricing] = await Promise.all([
      this.listMediaTypes(),
      this.getPricingRuleMaps(),
    ]);
    return media.filter((item) => pricing.mediaPrices.has(item.id));
  }

  async listHandwritingProfiles(user: User) {
    const [systemProfiles, customProfiles] = await Promise.all([
      this.prisma.handwritingProfile.findMany({
        where: {
          type: HandwritingProfileType.PRESET,
          ownerId: null,
          systemCode: { in: SYSTEM_HANDWRITING_CODES },
          status: HandwritingProfileStatus.ACTIVE,
          assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
        },
      }),
      this.prisma.handwritingProfile.findMany({
        where: {
          type: HandwritingProfileType.CUSTOM,
          ownerId: user.id,
          status: HandwritingProfileStatus.ACTIVE,
          assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
          preparation: {
            is: { status: HandwritingPreparationStatus.COMPLETED },
          },
        },
        orderBy: { name: 'asc' },
      }),
    ]);
    const systemByCode = new Map(
      systemProfiles.map((profile) => [profile.systemCode, profile]),
    );
    return [
      ...SYSTEM_HANDWRITING_PROFILES.flatMap(({ code }) => {
        const profile = systemByCode.get(code);
        return profile === undefined ? [] : [profile];
      }),
      ...customProfiles,
    ];
  }

  listAdminHandwritingProfiles(page = 0) {
    return this.prisma.handwritingProfile.findMany({
      orderBy: [{ status: 'asc' }, { type: 'asc' }, { name: 'asc' }],
      skip: Math.max(0, page) * 8,
      take: 9,
    });
  }

  listActiveHandwritingProfilesForAdmin() {
    return this.prisma.handwritingProfile.findMany({
      where: { status: HandwritingProfileStatus.ACTIVE },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    });
  }

  getAdminHandwritingProfile(id: string) {
    return this.prisma.handwritingProfile.findUnique({ where: { id } });
  }

  async listPricedHandwritingProfiles(user: User) {
    const [profiles, pricing] = await Promise.all([
      this.listHandwritingProfiles(user),
      this.getPricingRuleMaps(),
    ]);
    return profiles.filter(
      (profile) =>
        (pricing.handwritingCoefficients.has(profile.id) ||
          (profile.type === HandwritingProfileType.CUSTOM &&
            pricing.handwritingCoefficients.has(
              CUSTOM_HANDWRITING_PRICING_KEY,
            ))) &&
        (profile.type !== HandwritingProfileType.CUSTOM ||
          pricing.customHandwritingSetupPrices.has(profile.id) ||
          pricing.customHandwritingSetupPrices.has(
            CUSTOM_HANDWRITING_PRICING_KEY,
          )),
    );
  }

  async getPricingRulesSnapshot() {
    const [draft, published] = await Promise.all([
      this.prisma.pricingConfigurationVersion.findFirst({
        where: { status: PricingConfigurationStatus.DRAFT },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, rules: true },
      }),
      this.prisma.pricingConfigurationVersion.findFirst({
        where: { status: PricingConfigurationStatus.PUBLISHED },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, rules: true },
      }),
    ]);
    return { draft, published };
  }

  private async getPricingRuleMaps() {
    const { draft, published } = await this.getPricingRulesSnapshot();
    const draftRules = this.record(draft?.rules);
    const publishedRules = this.record(published?.rules);
    return {
      draftTariffVersionIds: new Set(
        Object.keys(this.record(draftRules?.tariffPricesByVersion) ?? {}),
      ),
      publishedTariffVersionIds: new Set(
        Object.keys(this.record(publishedRules?.tariffPricesByVersion) ?? {}),
      ),
      toolCharges: new Set(
        Object.keys(
          this.record(publishedRules?.toolChargesByToolAndCategory) ?? {},
        ),
      ),
      mediaPrices: new Set(
        Object.keys(this.record(publishedRules?.mediaPrices) ?? {}),
      ),
      handwritingCoefficients: new Set(
        Object.keys(this.record(publishedRules?.handwritingCoefficients) ?? {}),
      ),
      customHandwritingSetupPrices: new Set(
        Object.keys(
          this.record(publishedRules?.customHandwritingSetupPrices) ?? {},
        ),
      ),
    };
  }

  private record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }
}
