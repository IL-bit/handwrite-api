import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingProfileStatus,
  PricingConfigurationStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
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

const BOOTSTRAP_LOCK_KEY = 2026111301;
const BOOTSTRAP_METADATA_KEY = 'catalog-bootstrap';
const INITIAL_EFFECTIVE_AT = new Date('2026-11-12T18:00:00.000Z');

interface BootstrapResult {
  changed: boolean;
  pricingPublished: boolean;
}

@Injectable()
export class CatalogBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CatalogBootstrapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly compilerResources: CompilerResourcesService,
    private readonly readiness: CatalogReadinessService,
    private readonly pricingConfiguration: PricingConfigurationService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const adminId = this.config.get('TELEGRAM_ADMIN_ID', { infer: true });
    const environment = this.config.get('NODE_ENV', { infer: true });
    if (environment === 'test') return;
    if (adminId === undefined) {
      if (environment === 'production') {
        throw new Error('TELEGRAM_ADMIN_ID is required for catalog bootstrap');
      }
      return;
    }
    this.logger.log('CATALOG_BOOTSTRAP_STARTED');
    try {
      await this.compilerResources.ensureSystemResources();
      const result = await this.reconcile(BigInt(adminId));
      this.logger.log(
        result.changed
          ? 'CATALOG_BOOTSTRAP_APPLIED'
          : 'CATALOG_BOOTSTRAP_NO_CHANGES',
      );
      if (result.pricingPublished) this.logger.log('PRICING_RELEASE_PUBLISHED');
      await this.readiness.reconcile();
    } catch {
      this.logger.error('CATALOG_BOOTSTRAP_FAILED');
      await this.recordFailure(BigInt(adminId));
    }
  }

  private async recordFailure(adminTelegramId: bigint): Promise<void> {
    const fingerprint = createHash('sha256')
      .update('CATALOG_BOOTSTRAP_FAILED')
      .digest('hex');
    const admin = await this.prisma.user.upsert({
      where: { telegramId: adminTelegramId },
      create: { telegramId: adminTelegramId, role: UserRole.ADMIN },
      update: { role: UserRole.ADMIN },
    });
    const details = {
      code: 'CATALOG_BOOTSTRAP_FAILED',
      severity: 'BLOCKING',
      title: 'Не удалось применить стартовый каталог',
      explanation:
        'Последняя целая опубликованная версия сохранена. Проверьте assets и правила, затем повторите запуск.',
      affectedClientFlow: 'Новые заказы',
      repairAction: 'admin:catalog:readiness',
      repairLabel: '🔄 Проверить снова',
      fingerprint,
      state: 'INVALID_VALUE',
      group: 'SYSTEM',
      scope: 'STANDARD_ORDER',
    };
    await this.prisma.catalogIssueState.upsert({
      where: { fingerprint },
      create: {
        fingerprint,
        code: 'CATALOG_BOOTSTRAP_FAILED',
        severity: 'BLOCKING',
        details,
      },
      update: {
        status: 'OPEN',
        severity: 'BLOCKING',
        details,
        lastDetectedAt: new Date(),
        resolvedAt: null,
      },
    });
    await this.prisma.botNotification.upsert({
      where: {
        idempotencyKey: `catalog-bootstrap-failed:${CATALOG_BOOTSTRAP_MANIFEST.release}`,
      },
      create: {
        userId: admin.id,
        type: 'CATALOG_READINESS_ALERT',
        idempotencyKey: `catalog-bootstrap-failed:${CATALOG_BOOTSTRAP_MANIFEST.release}`,
        payload: { ready: false, issues: [details] },
      },
      update: {},
    });
  }

  async reconcile(adminTelegramId: bigint): Promise<BootstrapResult> {
    return this.prisma.$transaction(
      async (transaction) => {
        await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK_KEY})`;
        const admin = await transaction.user.upsert({
          where: { telegramId: adminTelegramId },
          create: { telegramId: adminTelegramId, role: UserRole.ADMIN },
          update: { role: UserRole.ADMIN },
        });
        const existingCount = await transaction.tariffVersion.count();
        const effectiveAt =
          existingCount === 0 ? INITIAL_EFFECTIVE_AT : new Date();
        const tariffVersionIds: Record<string, string> = {};
        let changed = false;
        for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tariffs) {
          const result = await this.reconcileTariff(
            transaction,
            admin,
            definition,
            effectiveAt,
          );
          tariffVersionIds[definition.code] = result.id;
          changed ||= result.changed;
        }

        const systemProfiles = await transaction.handwritingProfile.findMany({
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
              take: 1,
            },
          },
        });
        const systemProfileIds: Record<string, string> = {};
        for (const definition of CATALOG_BOOTSTRAP_MANIFEST.systemFontAssets) {
          const profile = systemProfiles.find(
            ({ systemCode }) => systemCode === definition.code,
          );
          if (
            profile === undefined ||
            profile.assets[0]?.sha256 !==
              loadSystemHandwritingAsset(definition.code).checksum
          ) {
            throw new Error(`SYSTEM_FONT_NOT_READY:${definition.code}`);
          }
          systemProfileIds[definition.code] = profile.id;
          const asset = profile.assets[0];
          const audited = await transaction.adminAuditEvent.findFirst({
            where: {
              action: 'CATALOG_BOOTSTRAP_SYSTEM_FONT_READY',
              entityType: 'HandwritingAsset',
              entityId: asset.id,
            },
            select: { id: true },
          });
          if (audited === null) {
            await transaction.adminAuditEvent.create({
              data: {
                actorUserId: admin.id,
                action: 'CATALOG_BOOTSTRAP_SYSTEM_FONT_READY',
                entityType: 'HandwritingAsset',
                entityId: asset.id,
                metadata: {
                  release: definition.release,
                  checksum: asset.sha256,
                },
              },
            });
            changed = true;
          }
        }

        const pricingPublished = await this.reconcilePricing(
          transaction,
          admin,
          tariffVersionIds,
          systemProfileIds,
        );
        changed ||= pricingPublished;
        await transaction.systemMetadata.upsert({
          where: { key: BOOTSTRAP_METADATA_KEY },
          create: {
            key: BOOTSTRAP_METADATA_KEY,
            value: {
              release: CATALOG_BOOTSTRAP_MANIFEST.release,
              manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
              appliedAt: new Date().toISOString(),
            },
          },
          update: {
            value: {
              release: CATALOG_BOOTSTRAP_MANIFEST.release,
              manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
              appliedAt: new Date().toISOString(),
            },
          },
        });
        return { changed, pricingPublished };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private async reconcileTariff(
    transaction: Prisma.TransactionClient,
    admin: User,
    definition: (typeof CATALOG_BOOTSTRAP_MANIFEST.tariffs)[number],
    effectiveAt: Date,
  ): Promise<{ id: string; changed: boolean }> {
    const tariff = await transaction.tariff.upsert({
      where: { code: definition.code },
      create: { code: definition.code, isActive: true },
      update: { isActive: true },
    });
    const current = await transaction.tariffVersion.findFirst({
      where: {
        tariffId: tariff.id,
        validFrom: { lte: effectiveAt },
        OR: [{ validTo: null }, { validTo: { gt: effectiveAt } }],
      },
      orderBy: { version: 'desc' },
    });
    if (
      current !== null &&
      current.displayName === definition.displayName &&
      current.description === definition.description &&
      current.pricePerPageKgs.equals(definition.pricePerPageKgs) &&
      current.includedDrawingType === definition.includedDrawingType &&
      current.includedDrawingCount === definition.includedDrawingCount
    ) {
      return { id: current.id, changed: false };
    }
    const highest = await transaction.tariffVersion.aggregate({
      where: { tariffId: tariff.id },
      _max: { version: true },
    });
    if (current !== null) {
      await transaction.tariffVersion.update({
        where: { id: current.id },
        data: { validTo: effectiveAt },
      });
    }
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
    await transaction.adminAuditEvent.create({
      data: {
        actorUserId: admin.id,
        action: 'CATALOG_BOOTSTRAP_TARIFF_VERSION_CREATED',
        entityType: 'TariffVersion',
        entityId: created.id,
        metadata: {
          release: CATALOG_BOOTSTRAP_MANIFEST.release,
          tariffCode: definition.code,
          version: created.version,
        },
      },
    });
    return { id: created.id, changed: true };
  }

  private async reconcilePricing(
    transaction: Prisma.TransactionClient,
    admin: User,
    tariffVersionIds: Record<string, string>,
    systemProfileIds: Record<string, string>,
  ): Promise<boolean> {
    const published = await transaction.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      orderBy: { version: 'desc' },
    });
    const base: PricingRules =
      published === null
        ? {
            schemaVersion: 1,
            quoteValidityMinutes:
              CATALOG_BOOTSTRAP_MANIFEST.defaultQuoteValidityMinutes,
            tariffPricesByVersion: {},
            roundingPolicy: CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy,
          }
        : validatePricingRules(published.rules);
    const interProfileId = systemProfileIds.INTER;
    const montserratProfileId = systemProfileIds.MONTSERRAT;
    if (interProfileId === undefined || montserratProfileId === undefined) {
      throw new Error('SYSTEM_FONT_PROFILE_IDS_MISSING');
    }
    const tariffPricesByVersion: Record<string, string> = {};
    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tariffs) {
      const versionId = tariffVersionIds[definition.code];
      if (versionId === undefined) throw new Error('TARIFF_VERSION_ID_MISSING');
      tariffPricesByVersion[versionId] = definition.pricePerPageKgs;
    }
    const handwritingCoefficients = {
      ...(base.handwritingCoefficients ?? {}),
      [interProfileId]: '1',
      [montserratProfileId]: '1',
      [CUSTOM_HANDWRITING_PRICING_KEY]:
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.customDefaultCoefficient,
    };
    const rules = validatePricingRules({
      ...base,
      tariffPricesByVersion,
      drawingPricesByTypeAndComplexity:
        CATALOG_BOOTSTRAP_MANIFEST.drawingPricesByTypeAndComplexity,
      handwritingCoefficients,
      customHandwritingSetupPrices: {
        ...(base.customHandwritingSetupPrices ?? {}),
        [CUSTOM_HANDWRITING_PRICING_KEY]:
          CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing
            .customDefaultSetupPriceKgs,
      },
      quoteValidityMinutes:
        published === null
          ? CATALOG_BOOTSTRAP_MANIFEST.defaultQuoteValidityMinutes
          : base.quoteValidityMinutes,
      roundingPolicy:
        published === null
          ? CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy
          : base.roundingPolicy,
    });
    const nextChecksum = checksum(rules);
    if (published?.checksum === nextChecksum) return false;
    await this.pricingConfiguration.validateCatalogReferences(
      rules,
      transaction,
    );
    const highest = await transaction.pricingConfigurationVersion.aggregate({
      _max: { version: true },
    });
    if (published !== null) {
      await transaction.pricingConfigurationVersion.update({
        where: { id: published.id },
        data: { status: PricingConfigurationStatus.RETIRED },
      });
    }
    const created = await transaction.pricingConfigurationVersion.create({
      data: {
        version: (highest._max.version ?? 0) + 1,
        status: PricingConfigurationStatus.PUBLISHED,
        rules: rules as unknown as Prisma.InputJsonValue,
        checksum: nextChecksum,
        createdByUserId: admin.id,
        publishedByUserId: admin.id,
        publishedAt: new Date(),
      },
    });
    await transaction.adminAuditEvent.create({
      data: {
        actorUserId: admin.id,
        action: 'CATALOG_BOOTSTRAP_PRICING_PUBLISHED',
        entityType: 'PricingConfigurationVersion',
        entityId: created.id,
        metadata: {
          release: CATALOG_BOOTSTRAP_MANIFEST.release,
          version: created.version,
          checksum: created.checksum,
        },
      },
    });
    return true;
  }
}
