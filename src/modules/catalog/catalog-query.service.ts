import { Injectable, Optional } from '@nestjs/common';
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
import { HandwritingCoefficientService } from '../pricing/handwriting-coefficient.service.js';
import {
  HANDWRITING_ORDERABLE_PAID_STATUSES,
  HANDWRITING_ORDERABLE_UNPAID_STATUSES,
} from '../handwriting/handwriting-preparation-state.js';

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
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly handwritingCoefficients?: HandwritingCoefficientService,
  ) {}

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

    const versions = await this.prisma.tariffVersion.findMany({
      where: {
        id: { in: versionIds },
        tariff: { isActive: true },
        validFrom: { lte: at },
        OR: [{ validTo: null }, { validTo: { gt: at } }],
      },
      include: { tariff: true },
      orderBy: [{ tariff: { code: 'asc' } }, { version: 'desc' }],
    });
    return versions.map((version) => ({
      ...version,
      drawingPricePerExtraKgs: pricing.drawingPricePerExtraValues[version.id],
    }));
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
    return tools.flatMap((tool) => {
      const priceKgs = pricing.toolChargeValues[`${tool.id}:${category}`];
      return priceKgs === undefined ? [] : [{ ...tool, priceKgs }];
    });
  }

  listMediaTypes() {
    return this.prisma.mediaType.findMany({
      where: { isActive: true, kind: { not: null } },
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
    return media.flatMap((item) => {
      const priceKgs = pricing.mediaPriceValues[item.id];
      return priceKgs === undefined ? [] : [{ ...item, priceKgs }];
    });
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
          status: {
            in: [
              HandwritingProfileStatus.DRAFT,
              HandwritingProfileStatus.ACTIVE,
            ],
          },
          OR: [
            {
              assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
              preparation: {
                is: { status: HandwritingPreparationStatus.COMPLETED },
              },
            },
            {
              preparation: {
                is: {
                  paidAt: null,
                  status: { in: [...HANDWRITING_ORDERABLE_UNPAID_STATUSES] },
                  sourceFiles: {
                    some: { kind: 'CLIENT_PDF', deletedAt: null },
                  },
                },
              },
            },
            {
              preparation: {
                is: {
                  paidAt: { not: null },
                  status: { in: [...HANDWRITING_ORDERABLE_PAID_STATUSES] },
                  sourceFiles: {
                    some: { kind: 'CLIENT_PDF', deletedAt: null },
                  },
                },
              },
            },
          ],
        },
        include: { preparation: { select: { status: true, paidAt: true } } },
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
      where: { deletedAt: null },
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
    return this.prisma.handwritingProfile.findUnique({
      where: { id },
      include: {
        preparation: {
          include: {
            sourceFiles: { orderBy: { version: 'desc' } },
            paidInvoice: {
              select: {
                id: true,
                publicId: true,
                order: { select: { id: true, publicId: true } },
              },
            },
          },
        },
        assets: {
          where: { status: HandwritingAssetStatus.ACTIVE },
          select: { id: true, version: true },
          take: 1,
        },
      },
    });
  }

  async listPricedHandwritingProfiles(user: User) {
    const [profiles, pricing, paidSetupProfileIds] = await Promise.all([
      this.listHandwritingProfiles(user),
      this.getPricingRuleMaps(),
      this.paidCustomHandwritingSetupProfileIds(user.id),
    ]);
    const customDefault =
      pricing.handwritingCoefficientValues[CUSTOM_HANDWRITING_PRICING_KEY];
    const measured =
      customDefault === undefined || this.handwritingCoefficients === undefined
        ? new Map<string, string>()
        : await this.handwritingCoefficients.forProfiles(
            profiles
              .filter(
                (profile) =>
                  profile.type === HandwritingProfileType.CUSTOM &&
                  pricing.handwritingCoefficientValues[profile.id] ===
                    undefined,
              )
              .map(({ id }) => id),
            customDefault,
          );
    return profiles.flatMap((profile) => {
      const coefficient =
        pricing.handwritingCoefficientValues[profile.id] ??
        (profile.type === HandwritingProfileType.CUSTOM
          ? (measured.get(profile.id) ?? customDefault)
          : undefined);
      const setupPriceKgs =
        profile.type === HandwritingProfileType.CUSTOM
          ? (pricing.customHandwritingSetupPriceValues[profile.id] ??
            pricing.customHandwritingSetupPriceValues[
              CUSTOM_HANDWRITING_PRICING_KEY
            ])
          : undefined;
      if (
        coefficient === undefined ||
        (profile.type === HandwritingProfileType.CUSTOM &&
          setupPriceKgs === undefined)
      ) {
        return [];
      }
      return [
        {
          ...profile,
          coefficient,
          setupPriceKgs,
          setupAlreadyPaid:
            this.preparationPaid(profile) ||
            paidSetupProfileIds.has(profile.id),
        },
      ];
    });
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
    const toolChargeValues = this.stringRecord(
      publishedRules?.toolChargesByToolAndCategory,
    );
    const mediaPriceValues = this.stringRecord(publishedRules?.mediaPrices);
    const handwritingCoefficientValues = this.stringRecord(
      publishedRules?.handwritingCoefficients,
    );
    const customHandwritingSetupPriceValues = this.stringRecord(
      publishedRules?.customHandwritingSetupPrices,
    );
    const drawingPricePerExtraValues = this.stringRecord(
      publishedRules?.drawingPricePerExtraByTariffVersion,
    );
    return {
      draftTariffVersionIds: new Set(
        Object.keys(this.record(draftRules?.tariffPricesByVersion) ?? {}),
      ),
      publishedTariffVersionIds: new Set(
        Object.keys(this.record(publishedRules?.tariffPricesByVersion) ?? {}),
      ),
      toolChargeValues,
      mediaPriceValues,
      handwritingCoefficientValues,
      customHandwritingSetupPriceValues,
      drawingPricePerExtraValues,
    };
  }

  private preparationPaid(profile: object): boolean {
    const preparation = this.record(
      (profile as { preparation?: unknown }).preparation,
    );
    return preparation?.paidAt instanceof Date;
  }

  private record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private stringRecord(value: unknown): Record<string, string> {
    const record = this.record(value);
    if (record === null) return {};
    return Object.fromEntries(
      Object.entries(record).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  }

  private async paidCustomHandwritingSetupProfileIds(
    userId: string,
  ): Promise<Set<string>> {
    const invoices = await this.prisma.invoice.findMany({
      where: {
        status: 'PAID',
        order: { userId },
        priceSnapshot: {
          path: ['inputs', 'isCustomHandwriting'],
          equals: true,
        },
      },
      select: { priceSnapshot: true },
    });
    const profileIds = new Set<string>();
    for (const { priceSnapshot } of invoices) {
      const breakdown = this.record(this.record(priceSnapshot)?.breakdown);
      const lineItems = Array.isArray(breakdown?.lineItems)
        ? breakdown.lineItems
        : [];
      for (const value of lineItems) {
        const item = this.record(value);
        if (
          item?.kind === 'HANDWRITING_SETUP' &&
          typeof item.ruleCode === 'string' &&
          item.ruleCode.startsWith('handwriting-setup:')
        ) {
          profileIds.add(item.ruleCode.slice('handwriting-setup:'.length));
        }
      }
    }
    return profileIds;
  }
}
