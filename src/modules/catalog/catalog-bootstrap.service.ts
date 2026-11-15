import { Injectable } from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingProfileStatus,
  PricingConfigurationStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { CompilerResourcesService } from '../compiler/compiler-resources.service.js';
import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { checksum, validatePricingRules } from '../pricing/pricing-rules.js';
import type { PricingRules } from '../pricing/pricing.types.js';
import { PricingConfigurationService } from '../pricing/pricing-configuration.service.js';
import { CUSTOM_HANDWRITING_PRICING_KEY } from './system-handwriting.js';
import {
  CATALOG_BOOTSTRAP_MANIFEST,
  CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
} from './catalog-bootstrap.manifest.js';
import { CatalogReadinessService } from './catalog-readiness.service.js';

const RELEASE_LOCK_KEY = 2026111501;
const RELEASE_METADATA_KEY = `catalog-release:${CATALOG_BOOTSTRAP_MANIFEST.release}`;

export interface CatalogReleaseResult {
  changed: boolean;
  pricingPublished: boolean;
}

@Injectable()
export class CatalogBootstrapService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly compilerResources: CompilerResourcesService,
    private readonly readiness: CatalogReadinessService,
    private readonly pricingConfiguration: PricingConfigurationService,
  ) {}

  async reconcile(adminTelegramId: bigint): Promise<CatalogReleaseResult> {
    const current = await this.prisma.systemMetadata.findUnique({
      where: { key: RELEASE_METADATA_KEY },
    });
    if (this.isCurrentRelease(current?.value)) {
      return { changed: false, pricingPublished: false };
    }
    await this.compilerResources.ensureSystemResources();
    return this.prisma.$transaction(
      async (transaction) => {
        await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${RELEASE_LOCK_KEY})`;
        const marker = await transaction.systemMetadata.findUnique({
          where: { key: RELEASE_METADATA_KEY },
        });
        if (this.isCurrentRelease(marker?.value)) {
          return { changed: false, pricingPublished: false };
        }
        if (marker !== null)
          throw new Error('CATALOG_RELEASE_CHECKSUM_CONFLICT');

        const admin = await transaction.user.upsert({
          where: { telegramId: adminTelegramId },
          create: { telegramId: adminTelegramId, role: UserRole.ADMIN },
          update: { role: UserRole.ADMIN },
        });
        const effectiveAt = new Date();
        const tariffVersionIds: Record<string, string> = {};
        for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tariffs) {
          tariffVersionIds[definition.code] = await this.releaseTariff(
            transaction,
            admin,
            definition,
            effectiveAt,
          );
        }

        const toolIds: Record<string, string> = {};
        for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tools) {
          toolIds[definition.code] = await this.releaseTool(
            transaction,
            admin,
            definition,
          );
        }
        const mediaIds: Record<string, string> = {};
        for (const definition of CATALOG_BOOTSTRAP_MANIFEST.media) {
          mediaIds[definition.code] = await this.releaseMedia(
            transaction,
            admin,
            definition,
          );
        }

        const systemProfileIds = await this.systemProfileIds(transaction);
        await this.publishPricing(
          transaction,
          admin,
          tariffVersionIds,
          systemProfileIds,
          toolIds,
          mediaIds,
        );
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'CATALOG_RELEASE_APPLIED',
            entityType: 'SystemMetadata',
            entityId: RELEASE_METADATA_KEY,
            metadata: {
              release: CATALOG_BOOTSTRAP_MANIFEST.release,
              manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
            },
          },
        });
        await transaction.systemMetadata.create({
          data: {
            key: RELEASE_METADATA_KEY,
            value: {
              release: CATALOG_BOOTSTRAP_MANIFEST.release,
              manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
              appliedAt: new Date().toISOString(),
            },
          },
        });
        return { changed: true, pricingPublished: true };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 15_000,
        timeout: 120_000,
      },
    );
  }

  async verify(): Promise<void> {
    const marker = await this.prisma.systemMetadata.findUnique({
      where: { key: RELEASE_METADATA_KEY },
    });
    if (!this.isCurrentRelease(marker?.value)) {
      throw new Error('CATALOG_RELEASE_MARKER_MISSING');
    }
    const report = await this.readiness.check();
    if (!report.ready) {
      throw new Error(
        `CATALOG_VERIFY_FAILED:${report.issues
          .filter((issue) => issue.severity === 'BLOCKING')
          .map((issue) => issue.code)
          .join(',')}`,
      );
    }
  }

  releaseIdentity(): { release: string; manifestChecksum: string } {
    return {
      release: CATALOG_BOOTSTRAP_MANIFEST.release,
      manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
    };
  }

  private async releaseTariff(
    transaction: Prisma.TransactionClient,
    admin: User,
    definition: (typeof CATALOG_BOOTSTRAP_MANIFEST.tariffs)[number],
    effectiveAt: Date,
  ): Promise<string> {
    const tariff = await transaction.tariff.upsert({
      where: { code: definition.code },
      create: { code: definition.code, isActive: true },
      update: { isActive: true },
    });
    await transaction.tariffVersion.updateMany({
      where: {
        tariffId: tariff.id,
        validFrom: { lte: effectiveAt },
        OR: [{ validTo: null }, { validTo: { gt: effectiveAt } }],
      },
      data: { validTo: effectiveAt },
    });
    const highest = await transaction.tariffVersion.aggregate({
      where: { tariffId: tariff.id },
      _max: { version: true },
    });
    const created = await transaction.tariffVersion.create({
      data: {
        tariffId: tariff.id,
        version: (highest._max.version ?? 0) + 1,
        displayName: definition.displayName,
        description: definition.description,
        pricePerPageKgs: definition.pricePerPageKgs,
        includedDrawingType: definition.includedDrawingType,
        includedDrawingCount: definition.includedDrawingCount,
        validFrom: effectiveAt,
        createdByUserId: admin.id,
      },
    });
    await this.auditCanonical(transaction, admin, 'TariffVersion', created.id, {
      code: definition.code,
      version: created.version,
    });
    return created.id;
  }

  private async releaseTool(
    transaction: Prisma.TransactionClient,
    admin: User,
    definition: (typeof CATALOG_BOOTSTRAP_MANIFEST.tools)[number],
  ): Promise<string> {
    const tool = await transaction.tool.upsert({
      where: { code: definition.code },
      create: {
        code: definition.code,
        displayName: definition.displayName,
        type: definition.type,
        color: definition.color,
        variant: definition.variant,
        sortOrder: definition.sortOrder,
        isActive: true,
      },
      update: {
        displayName: definition.displayName,
        type: definition.type,
        color: definition.color,
        variant: definition.variant,
        sortOrder: definition.sortOrder,
        isActive: true,
      },
    });
    await this.auditCanonical(transaction, admin, 'Tool', tool.id, {
      code: definition.code,
    });
    return tool.id;
  }

  private async releaseMedia(
    transaction: Prisma.TransactionClient,
    admin: User,
    definition: (typeof CATALOG_BOOTSTRAP_MANIFEST.media)[number],
  ): Promise<string> {
    const data = {
      displayName: definition.displayName,
      kind: definition.kind,
      requiresMeeting: definition.requiresMeeting,
      metadata: definition.metadata,
      isActive: true,
    };
    const media = await transaction.mediaType.upsert({
      where: { code: definition.code },
      create: { code: definition.code, ...data },
      update: data,
    });
    await this.auditCanonical(transaction, admin, 'MediaType', media.id, {
      code: definition.code,
    });
    return media.id;
  }

  private async systemProfileIds(
    transaction: Prisma.TransactionClient,
  ): Promise<Record<string, string>> {
    const profiles = await transaction.handwritingProfile.findMany({
      where: {
        systemCode: {
          in: CATALOG_BOOTSTRAP_MANIFEST.systemFontAssets.map(
            ({ code }) => code,
          ),
        },
        status: HandwritingProfileStatus.ACTIVE,
        assets: { some: { status: HandwritingAssetStatus.ACTIVE } },
      },
      include: {
        assets: {
          where: { status: HandwritingAssetStatus.ACTIVE },
          orderBy: { version: 'desc' },
          take: 1,
        },
      },
    });
    const ids: Record<string, string> = {};
    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.systemFontAssets) {
      const profile = profiles.find(
        ({ systemCode }) => systemCode === definition.code,
      );
      if (
        profile === undefined ||
        profile.assets[0]?.sha256 !==
          loadSystemHandwritingAsset(definition.code).checksum
      ) {
        throw new Error(`SYSTEM_FONT_NOT_READY:${definition.code}`);
      }
      ids[definition.code] = profile.id;
    }
    return ids;
  }

  private async publishPricing(
    transaction: Prisma.TransactionClient,
    admin: User,
    tariffVersionIds: Record<string, string>,
    systemProfileIds: Record<string, string>,
    toolIds: Record<string, string>,
    mediaIds: Record<string, string>,
  ): Promise<void> {
    const published = await transaction.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      orderBy: { version: 'desc' },
    });
    const previous =
      published === null ? null : validatePricingRules(published.rules);
    const tariffPricesByVersion: Record<string, string> = {};
    const drawingPricePerExtraByTariffVersion: Record<string, string> = {};
    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tariffs) {
      const versionId = tariffVersionIds[definition.code];
      if (versionId === undefined) throw new Error('TARIFF_VERSION_ID_MISSING');
      tariffPricesByVersion[versionId] = definition.pricePerPageKgs;
      drawingPricePerExtraByTariffVersion[versionId] =
        definition.drawingPricePerExtraKgs;
    }
    const handwritingCoefficients = {
      ...(previous?.handwritingCoefficients ?? {}),
      [this.requiredId(systemProfileIds, 'INTER')]:
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.systemCoefficient,
      [this.requiredId(systemProfileIds, 'MONTSERRAT')]:
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.systemCoefficient,
      [CUSTOM_HANDWRITING_PRICING_KEY]:
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.customDefaultCoefficient,
    };
    const toolChargesByToolAndCategory = {
      ...(previous?.toolChargesByToolAndCategory ?? {}),
    };
    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tools) {
      const toolId = this.requiredId(toolIds, definition.code);
      for (const [category, amount] of Object.entries(
        definition.chargesByCategory,
      )) {
        toolChargesByToolAndCategory[`${toolId}:${category}`] = amount;
      }
    }
    const mediaPrices = { ...(previous?.mediaPrices ?? {}) };
    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.media) {
      mediaPrices[this.requiredId(mediaIds, definition.code)] =
        definition.priceKgs;
    }
    const rules: PricingRules = validatePricingRules({
      schemaVersion: 3,
      quoteValidityMinutes:
        CATALOG_BOOTSTRAP_MANIFEST.defaultQuoteValidityMinutes,
      tariffPricesByVersion,
      drawingPricePerExtraByTariffVersion,
      toolChargesByToolAndCategory,
      mediaPrices,
      handwritingCoefficients,
      customHandwritingSetupPrices: {
        ...(previous?.customHandwritingSetupPrices ?? {}),
        [CUSTOM_HANDWRITING_PRICING_KEY]:
          CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing
            .customDefaultSetupPriceKgs,
      },
      urgencyCoefficients: CATALOG_BOOTSTRAP_MANIFEST.urgencyCoefficients,
      roundingPolicy: CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy,
    });
    await this.pricingConfiguration.validateCatalogReferences(
      rules,
      transaction,
    );
    const highest = await transaction.pricingConfigurationVersion.aggregate({
      _max: { version: true },
    });
    await transaction.pricingConfigurationVersion.updateMany({
      where: {
        status: {
          in: [
            PricingConfigurationStatus.DRAFT,
            PricingConfigurationStatus.PUBLISHED,
          ],
        },
      },
      data: { status: PricingConfigurationStatus.RETIRED },
    });
    const created = await transaction.pricingConfigurationVersion.create({
      data: {
        version: (highest._max.version ?? 0) + 1,
        status: PricingConfigurationStatus.PUBLISHED,
        rules: rules as unknown as Prisma.InputJsonValue,
        checksum: checksum(rules),
        createdByUserId: admin.id,
        publishedByUserId: admin.id,
        publishedAt: new Date(),
      },
    });
    await this.auditCanonical(
      transaction,
      admin,
      'PricingConfigurationVersion',
      created.id,
      { version: created.version, checksum: created.checksum },
    );
  }

  private async auditCanonical(
    transaction: Prisma.TransactionClient,
    admin: User,
    entityType: string,
    entityId: string,
    metadata: Record<string, string | number>,
  ): Promise<void> {
    await transaction.adminAuditEvent.create({
      data: {
        actorUserId: admin.id,
        action: 'CATALOG_RELEASE_ENTITY_APPLIED',
        entityType,
        entityId,
        metadata: {
          release: CATALOG_BOOTSTRAP_MANIFEST.release,
          ...metadata,
        },
      },
    });
  }

  private requiredId(ids: Record<string, string>, code: string): string {
    const id = ids[code];
    if (id === undefined) throw new Error(`CATALOG_ID_MISSING:${code}`);
    return id;
  }

  private isCurrentRelease(value: unknown): boolean {
    return (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).release ===
        CATALOG_BOOTSTRAP_MANIFEST.release &&
      (value as Record<string, unknown>).manifestChecksum ===
        CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM
    );
  }
}
