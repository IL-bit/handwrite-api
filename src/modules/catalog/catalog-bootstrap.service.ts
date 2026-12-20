import { ForbiddenException, Injectable } from '@nestjs/common';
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
import {
  isTariffPricingSchema,
  PRICING_EXPRESS_SCHEMA_VERSION,
  type PricingRules,
} from '../pricing/pricing.types.js';
import { PricingConfigurationService } from '../pricing/pricing-configuration.service.js';
import { CUSTOM_HANDWRITING_PRICING_KEY } from './system-handwriting.js';
import {
  CATALOG_BOOTSTRAP_MANIFEST,
  CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
} from './catalog-bootstrap.manifest.js';

const RELEASE_LOCK_KEY = 2026111501;
const RELEASE_METADATA_KEY = `catalog-release:${CATALOG_BOOTSTRAP_MANIFEST.release}`;
const RELEASE_LAST_ERROR_KEY = 'catalog-release:last-error';
const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_:,-]{2,200}$/u;

export type CatalogReleaseState =
  'NOT_APPLIED' | 'HEALTHY' | 'DRIFTED' | 'CHECKSUM_CONFLICT' | 'FAILED';

export interface CatalogReleaseChange {
  code: string;
  summary: string;
}

export interface CatalogReleasePreview {
  state: CatalogReleaseState;
  release: string;
  checksumPrefix: string;
  changes: CatalogReleaseChange[];
  publishedVersion: number | null;
  draftVersion: number | null;
  retiresDraft: boolean;
}

export interface CatalogReleaseResult {
  changed: boolean;
  pricingPublished: boolean;
  pricingVersion: number | null;
  state: 'HEALTHY';
}

export interface CatalogReleaseDiagnostics {
  preview: CatalogReleasePreview;
  marker: {
    release: string | null;
    checksumPrefix: string | null;
    appliedAt: string | null;
    repairedAt: string | null;
  } | null;
  verifyCode: string;
  lastError: { code: string; operation: string; at: string } | null;
}

type CatalogClient = Prisma.TransactionClient | PrismaService;

/** Returns a log-safe error code; never a message with free text or secrets. */
export function safeCatalogErrorCode(error: unknown, fallback: string): string {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  return SAFE_ERROR_CODE.test(message) ? message : fallback;
}

@Injectable()
export class CatalogBootstrapService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly compilerResources: CompilerResourcesService,
    private readonly pricingConfiguration: PricingConfigurationService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async preview(): Promise<CatalogReleasePreview> {
    return this.inspect(this.prisma);
  }

  async reconcile(adminTelegramId: bigint): Promise<CatalogReleaseResult> {
    const initial = await this.inspect(this.prisma);
    if (initial.state === 'NOT_APPLIED') {
      await this.compilerResources.ensureSystemResources();
    }
    const result = await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${RELEASE_LOCK_KEY})`;
      const preview = await this.inspect(transaction);
      if (preview.state === 'HEALTHY') return this.noop(preview);
      if (preview.state === 'DRIFTED')
        throw new Error('CATALOG_RELEASE_DRIFTED');
      if (preview.state === 'CHECKSUM_CONFLICT') {
        throw new Error('CATALOG_RELEASE_CHECKSUM_CONFLICT');
      }
      if (preview.state === 'FAILED') throw new Error('CATALOG_RELEASE_FAILED');
      return this.apply(transaction, adminTelegramId, 'APPLIED');
    }, this.transactionOptions());
    await this.verify();
    return result;
  }

  async repair(admin: User): Promise<CatalogReleaseResult> {
    this.assertRepairAdmin(admin);
    await this.compilerResources.ensureSystemResources();
    const result = await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${RELEASE_LOCK_KEY})`;
      const preview = await this.inspect(transaction);
      if (preview.state === 'HEALTHY') return this.noop(preview);
      if (preview.state === 'CHECKSUM_CONFLICT') {
        throw new Error('CATALOG_RELEASE_CHECKSUM_CONFLICT');
      }
      if (preview.state === 'FAILED') throw new Error('CATALOG_RELEASE_FAILED');
      return this.apply(
        transaction,
        admin.telegramId,
        preview.state === 'NOT_APPLIED' ? 'APPLIED' : 'REPAIRED',
      );
    }, this.transactionOptions());
    await this.verify();
    return result;
  }

  async verify(): Promise<void> {
    const preview = await this.inspect(this.prisma);
    if (preview.state === 'NOT_APPLIED')
      throw new Error('CATALOG_RELEASE_MARKER_MISSING');
    if (preview.state === 'CHECKSUM_CONFLICT') {
      throw new Error('CATALOG_RELEASE_CHECKSUM_CONFLICT');
    }
    if (preview.state === 'FAILED') throw new Error('CATALOG_VERIFY_FAILED');
    if (preview.state === 'HEALTHY') return;
    throw new Error(this.verifyErrorCode(preview.changes));
  }

  /** Read-only verify that reports the precise safe code instead of throwing. */
  async verifyCode(): Promise<string> {
    try {
      await this.verify();
      return 'CATALOG_VERIFY_OK';
    } catch (error) {
      return safeCatalogErrorCode(error, 'CATALOG_VERIFY_FAILED');
    }
  }

  async diagnostics(): Promise<CatalogReleaseDiagnostics> {
    const [preview, marker, lastError, verifyCode] = await Promise.all([
      this.preview(),
      this.prisma.systemMetadata.findUnique({
        where: { key: RELEASE_METADATA_KEY },
      }),
      this.prisma.systemMetadata.findUnique({
        where: { key: RELEASE_LAST_ERROR_KEY },
      }),
      this.verifyCode(),
    ]);
    const markerValue = this.record(marker?.value);
    const errorValue = this.record(lastError?.value);
    return {
      preview,
      marker:
        markerValue === null
          ? null
          : {
              release: this.stringOrNull(markerValue.release),
              checksumPrefix:
                this.stringOrNull(markerValue.manifestChecksum)?.slice(0, 12) ??
                null,
              appliedAt: this.stringOrNull(markerValue.appliedAt),
              repairedAt: this.stringOrNull(markerValue.repairedAt),
            },
      verifyCode,
      lastError:
        errorValue === null ||
        typeof errorValue.code !== 'string' ||
        typeof errorValue.at !== 'string'
          ? null
          : {
              code: errorValue.code,
              operation: this.stringOrNull(errorValue.operation) ?? 'unknown',
              at: errorValue.at,
            },
    };
  }

  /**
   * Best-effort persistence of the last safe failure code so the admin
   * diagnostics screen can show why a deploy/repair stopped. Never throws.
   */
  async recordFailure(
    operation: string,
    error: unknown,
    fallback = 'CATALOG_RELEASE_FAILED',
  ): Promise<string> {
    const code = safeCatalogErrorCode(error, fallback);
    const value = {
      code,
      operation,
      release: CATALOG_BOOTSTRAP_MANIFEST.release,
      checksumPrefix: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM.slice(0, 12),
      at: new Date().toISOString(),
    };
    try {
      await this.prisma.systemMetadata.upsert({
        where: { key: RELEASE_LAST_ERROR_KEY },
        create: { key: RELEASE_LAST_ERROR_KEY, value },
        update: { value },
      });
    } catch {
      // Database may be unreachable; the code is still returned for the log.
    }
    return code;
  }

  releaseIdentity(): { release: string; manifestChecksum: string } {
    return {
      release: CATALOG_BOOTSTRAP_MANIFEST.release,
      manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
    };
  }

  private async inspect(client: CatalogClient): Promise<CatalogReleasePreview> {
    try {
      const marker = await client.systemMetadata.findUnique({
        where: { key: RELEASE_METADATA_KEY },
      });
      if (marker !== null && !this.isCurrentRelease(marker.value)) {
        return this.previewResult('CHECKSUM_CONFLICT', [], null, null, false);
      }
      const inventory = await this.inventory(client);
      const changes = this.canonicalChanges(inventory);
      return this.previewResult(
        marker === null
          ? 'NOT_APPLIED'
          : changes.length === 0
            ? 'HEALTHY'
            : 'DRIFTED',
        changes,
        inventory.published?.version ?? null,
        inventory.draft?.version ?? null,
        // Conservative: anything except a pure re-activation may publish a
        // new pricing version, which supersedes the current draft.
        inventory.draft !== null &&
          changes.some(({ code }) => !code.endsWith('_MEDIA_INACTIVE')),
      );
    } catch {
      return this.previewResult('FAILED', [], null, null, false);
    }
  }

  private async inventory(client: CatalogClient) {
    const now = new Date();
    const [tariffs, tools, media, profiles, published, draft] =
      await Promise.all([
        client.tariff.findMany({
          include: {
            versions: {
              where: {
                validFrom: { lte: now },
                OR: [{ validTo: null }, { validTo: { gt: now } }],
              },
              orderBy: { version: 'desc' },
            },
          },
        }),
        client.tool.findMany({
          where: {
            code: {
              in: CATALOG_BOOTSTRAP_MANIFEST.tools.map(({ code }) => code),
            },
          },
        }),
        client.mediaType.findMany({
          where: {
            code: {
              in: CATALOG_BOOTSTRAP_MANIFEST.media.map(({ code }) => code),
            },
          },
        }),
        client.handwritingProfile.findMany({
          where: {
            systemCode: {
              in: CATALOG_BOOTSTRAP_MANIFEST.systemFontAssets.map(
                ({ code }) => code,
              ),
            },
          },
          include: {
            assets: {
              where: { status: HandwritingAssetStatus.ACTIVE },
              orderBy: { version: 'desc' },
              take: 1,
            },
          },
        }),
        client.pricingConfigurationVersion.findFirst({
          where: { status: PricingConfigurationStatus.PUBLISHED },
          orderBy: { version: 'desc' },
        }),
        client.pricingConfigurationVersion.findFirst({
          where: { status: PricingConfigurationStatus.DRAFT },
          orderBy: { version: 'desc' },
          select: { version: true },
        }),
      ]);
    return { tariffs, tools, media, profiles, published, draft };
  }

  private canonicalChanges(
    inventory: Awaited<ReturnType<CatalogBootstrapService['inventory']>>,
  ): CatalogReleaseChange[] {
    const changes: CatalogReleaseChange[] = [];
    let rules: PricingRules | null = null;
    if (inventory.published === null) {
      changes.push({
        code: 'PRICING_MISSING',
        summary: 'Опубликовать прайс schema v3',
      });
    } else {
      try {
        rules = validatePricingRules(inventory.published.rules);
      } catch {
        changes.push({
          code: 'PRICING_INVALID',
          summary: 'Заменить повреждённый опубликованный прайс',
        });
      }
    }
    if (
      rules !== null &&
      // An owner-published Express (v4) is kept, not "repaired" away.
      (!isTariffPricingSchema(rules.schemaVersion) ||
        !this.decimalEquals(rules.urgencyCoefficients?.STANDARD, '1') ||
        rules.quoteValidityMinutes !==
          CATALOG_BOOTSTRAP_MANIFEST.defaultQuoteValidityMinutes ||
        rules.roundingPolicy?.mode !==
          CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy.mode ||
        rules.roundingPolicy.scale !==
          CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy.scale)
    ) {
      changes.push({
        code: 'PRICING_SCHEMA_INVALID',
        summary: 'Восстановить schema v3 и системные правила прайса',
      });
    }

    if (
      rules !== null &&
      !this.decimalEquals(
        rules.minimumOrderKgs,
        CATALOG_BOOTSTRAP_MANIFEST.minimumOrderKgs,
      )
    ) {
      changes.push({
        code: 'PRICING_MINIMUM_ORDER_INVALID',
        summary: `Опубликовать минимальный заказ: ${CATALOG_BOOTSTRAP_MANIFEST.minimumOrderKgs} KGS`,
      });
    }

    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tariffs) {
      const tariff = inventory.tariffs.find(
        ({ code }) => code === definition.code,
      );
      const version = tariff?.versions[0];
      if (tariff === undefined || !tariff.isActive || version === undefined) {
        changes.push({
          code: `TARIFF_${definition.code}_MISSING`,
          summary: `Создать или активировать тариф ${definition.code}`,
        });
        continue;
      }
      if (
        version.displayName !== definition.displayName ||
        version.description !== definition.description ||
        !version.pricePerPageKgs.equals(definition.pricePerPageKgs) ||
        version.includedDrawingType !== definition.includedDrawingType ||
        version.includedDrawingCount !== definition.includedDrawingCount
      ) {
        changes.push({
          code: `TARIFF_${definition.code}_INVALID`,
          summary: `Создать корректную редакцию тарифа ${definition.code}`,
        });
      }
      if (
        rules !== null &&
        (!this.decimalEquals(
          rules.tariffPricesByVersion[version.id],
          definition.pricePerPageKgs,
        ) ||
          !this.decimalEquals(
            rules.drawingPricePerExtraByTariffVersion?.[version.id],
            definition.drawingPricePerExtraKgs,
          ))
      ) {
        changes.push({
          code: `PRICING_TARIFF_${definition.code}`,
          summary: `Опубликовать цену и allowance ${definition.code}`,
        });
      }
    }

    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.media) {
      const item = inventory.media.find(({ code }) => code === definition.code);
      const prefix =
        definition.code === 'A4_SHEETS' ? 'A4' : `MEDIA_${definition.code}`;
      if (item === undefined) {
        changes.push({
          code: `${prefix}_MEDIA_MISSING`,
          summary: `Создать ${definition.displayName}`,
        });
        continue;
      }
      if (!item.isActive) {
        changes.push({
          code: `${prefix}_MEDIA_INACTIVE`,
          summary: `Активировать ${definition.displayName}`,
        });
      }
      if (
        item.displayName !== definition.displayName ||
        item.kind !== definition.kind ||
        item.requiresMeeting !== definition.requiresMeeting ||
        checksum(item.metadata) !== checksum(definition.metadata)
      ) {
        changes.push({
          code: `${prefix}_MEDIA_INVALID`,
          summary: `Восстановить параметры ${definition.displayName}`,
        });
      }
      const price = rules?.mediaPrices?.[item.id];
      if (price === undefined) {
        changes.push({
          code: `${prefix}_PRICE_MISSING`,
          summary: `Опубликовать цену ${definition.displayName}: ${definition.priceKgs} KGS`,
        });
      } else if (
        rules !== null &&
        !this.decimalEquals(price, definition.priceKgs)
      ) {
        changes.push({
          code: `${prefix}_PRICE_INVALID`,
          summary: `Исправить цену ${definition.displayName}: ${definition.priceKgs} KGS`,
        });
      }
    }

    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tools) {
      const tool = inventory.tools.find(({ code }) => code === definition.code);
      if (
        tool === undefined ||
        !tool.isActive ||
        tool.displayName !== definition.displayName ||
        tool.type !== definition.type ||
        tool.color !== definition.color ||
        tool.variant !== definition.variant ||
        tool.sortOrder !== definition.sortOrder
      ) {
        changes.push({
          code: 'BLUE_PEN_INVALID',
          summary: 'Создать или восстановить Синюю ручку',
        });
      }
      if (
        tool !== undefined &&
        rules !== null &&
        Object.entries(definition.chargesByCategory).some(
          ([category, value]) =>
            !this.decimalEquals(
              rules.toolChargesByToolAndCategory?.[`${tool.id}:${category}`],
              value,
            ),
        )
      ) {
        changes.push({
          code: 'PRICING_BLUE_PEN_INVALID',
          summary: 'Опубликовать бесплатные правила Синей ручки',
        });
      }
    }

    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.systemFontAssets) {
      const profile = inventory.profiles.find(
        ({ systemCode }) => systemCode === definition.code,
      );
      if (
        profile === undefined ||
        profile.status !== HandwritingProfileStatus.ACTIVE ||
        profile.assets[0]?.sha256 !==
          loadSystemHandwritingAsset(definition.code).checksum
      ) {
        changes.push({
          code: `FONT_${definition.code}_INVALID`,
          summary: `Восстановить системный шрифт ${definition.code}`,
        });
        continue;
      }
      if (
        rules !== null &&
        !this.decimalEquals(
          rules.handwritingCoefficients?.[profile.id],
          CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.systemCoefficient,
        )
      ) {
        changes.push({
          code: `PRICING_FONT_${definition.code}_INVALID`,
          summary: `Опубликовать коэффициент ${definition.code}`,
        });
      }
    }
    if (
      rules !== null &&
      (!this.decimalEquals(
        rules.handwritingCoefficients?.[CUSTOM_HANDWRITING_PRICING_KEY],
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.customDefaultCoefficient,
      ) ||
        !this.decimalEquals(
          rules.customHandwritingSetupPrices?.[CUSTOM_HANDWRITING_PRICING_KEY],
          CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing
            .customDefaultSetupPriceKgs,
        ))
    ) {
      changes.push({
        code: 'PRICING_CUSTOM_FONT_INVALID',
        summary: 'Восстановить правила пользовательского почерка',
      });
    }
    return changes;
  }

  private async apply(
    transaction: Prisma.TransactionClient,
    adminTelegramId: bigint,
    mode: 'APPLIED' | 'REPAIRED',
  ): Promise<CatalogReleaseResult> {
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
    const pricing = await this.publishPricing(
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
        action: `CATALOG_RELEASE_${mode}`,
        entityType: 'SystemMetadata',
        entityId: RELEASE_METADATA_KEY,
        metadata: {
          release: CATALOG_BOOTSTRAP_MANIFEST.release,
          manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
          pricingVersion: pricing.version,
        },
      },
    });
    await transaction.systemMetadata.upsert({
      where: { key: RELEASE_METADATA_KEY },
      create: { key: RELEASE_METADATA_KEY, value: this.markerValue(mode) },
      update: { value: this.markerValue(mode) },
    });
    return {
      changed: true,
      pricingPublished: pricing.created,
      pricingVersion: pricing.version,
      state: 'HEALTHY',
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
      return current.id;
    }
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
  ): Promise<{ created: boolean; version: number }> {
    const published = await transaction.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      orderBy: { version: 'desc' },
    });
    const previous =
      published === null ? null : this.validRulesOrNull(published.rules);
    const tariffPricesByVersion: Record<string, string> = {};
    const drawingPricePerExtraByTariffVersion: Record<string, string> = {};
    for (const definition of CATALOG_BOOTSTRAP_MANIFEST.tariffs) {
      const versionId = this.requiredId(tariffVersionIds, definition.code);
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
    // The owner publishes Express from the bot (schema v4); a catalog release
    // must not silently take it away.
    const previousExpress = previous?.urgencyCoefficients?.EXPRESS;
    const rules = validatePricingRules({
      schemaVersion:
        previousExpress === undefined ? 3 : PRICING_EXPRESS_SCHEMA_VERSION,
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
      urgencyCoefficients: {
        ...CATALOG_BOOTSTRAP_MANIFEST.urgencyCoefficients,
        ...(previousExpress === undefined ? {} : { EXPRESS: previousExpress }),
      },
      minimumOrderKgs: CATALOG_BOOTSTRAP_MANIFEST.minimumOrderKgs,
      roundingPolicy: CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy,
    });
    await this.pricingConfiguration.validateCatalogReferences(
      rules,
      transaction,
    );
    const rulesChecksum = checksum(rules);
    if (published !== null && published.checksum === rulesChecksum) {
      return { created: false, version: published.version };
    }
    const highest = await transaction.pricingConfigurationVersion.aggregate({
      _max: { version: true },
    });
    const supersededDrafts =
      await transaction.pricingConfigurationVersion.findMany({
        where: { status: PricingConfigurationStatus.DRAFT },
        select: { id: true, version: true, checksum: true, rules: true },
      });
    for (const draft of supersededDrafts) {
      // A draft built on the old published rules would revert the release if
      // published later. The schema only allows RETIRED for rows that were
      // published (pricing_configuration_publish_check), so the full draft
      // snapshot is preserved in the audit log and the DRAFT row is removed.
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'CATALOG_RELEASE_DRAFT_SUPERSEDED',
          entityType: 'PricingConfigurationVersion',
          entityId: draft.id,
          metadata: {
            release: CATALOG_BOOTSTRAP_MANIFEST.release,
            version: draft.version,
            checksum: draft.checksum,
            rules: draft.rules as Prisma.InputJsonValue,
          },
        },
      });
    }
    if (supersededDrafts.length > 0) {
      await transaction.pricingConfigurationVersion.deleteMany({
        where: {
          id: { in: supersededDrafts.map(({ id }) => id) },
          status: PricingConfigurationStatus.DRAFT,
        },
      });
    }
    await transaction.pricingConfigurationVersion.updateMany({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      data: { status: PricingConfigurationStatus.RETIRED },
    });
    const created = await transaction.pricingConfigurationVersion.create({
      data: {
        version: (highest._max.version ?? 0) + 1,
        status: PricingConfigurationStatus.PUBLISHED,
        rules: rules as unknown as Prisma.InputJsonValue,
        checksum: rulesChecksum,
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
      {
        version: created.version,
        checksum: created.checksum,
      },
    );
    return { created: true, version: created.version };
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
        metadata: { release: CATALOG_BOOTSTRAP_MANIFEST.release, ...metadata },
      },
    });
  }

  private assertRepairAdmin(admin: User): void {
    const configured = this.config.get('TELEGRAM_ADMIN_ID', { infer: true });
    if (
      admin.role !== UserRole.ADMIN ||
      admin.isBlocked ||
      configured === undefined ||
      admin.telegramId !== BigInt(configured)
    ) {
      throw new ForbiddenException('Administrator access required');
    }
  }

  private verifyErrorCode(changes: CatalogReleaseChange[]): string {
    const codes = new Set(changes.map(({ code }) => code));
    if (codes.has('A4_MEDIA_MISSING')) return 'CATALOG_VERIFY_A4_MISSING';
    if (codes.has('A4_MEDIA_INACTIVE')) return 'CATALOG_VERIFY_A4_INACTIVE';
    if (codes.has('A4_PRICE_MISSING')) return 'CATALOG_VERIFY_A4_PRICE_MISSING';
    if (codes.has('A4_PRICE_INVALID'))
      return 'CATALOG_VERIFY_A4_PRICE_NOT_ZERO';
    if (
      [...codes].some(
        (code) =>
          code.startsWith('TARIFF_') || code.startsWith('PRICING_TARIFF_'),
      )
    )
      return 'CATALOG_VERIFY_TARIFFS_FAILED';
    if ([...codes].some((code) => code.includes('BLUE_PEN')))
      return 'CATALOG_VERIFY_BLUE_PEN_FAILED';
    if (
      [...codes].some(
        (code) => code.startsWith('FONT_') || code.startsWith('PRICING_FONT_'),
      )
    )
      return 'CATALOG_VERIFY_FONTS_FAILED';
    if ([...codes].some((code) => code.startsWith('MEDIA_')))
      return 'CATALOG_VERIFY_MEDIA_FAILED';
    if ([...codes].some((code) => code.startsWith('PRICING_')))
      return 'CATALOG_VERIFY_PRICING_SCHEMA_FAILED';
    return 'CATALOG_VERIFY_FAILED';
  }

  private previewResult(
    state: CatalogReleaseState,
    changes: CatalogReleaseChange[],
    publishedVersion: number | null,
    draftVersion: number | null,
    retiresDraft: boolean,
  ): CatalogReleasePreview {
    return {
      state,
      release: CATALOG_BOOTSTRAP_MANIFEST.release,
      checksumPrefix: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM.slice(0, 12),
      changes,
      publishedVersion,
      draftVersion,
      retiresDraft,
    };
  }

  private noop(preview: CatalogReleasePreview): CatalogReleaseResult {
    return {
      changed: false,
      pricingPublished: false,
      pricingVersion: preview.publishedVersion,
      state: 'HEALTHY',
    };
  }

  private markerValue(mode: 'APPLIED' | 'REPAIRED'): Prisma.InputJsonValue {
    return {
      release: CATALOG_BOOTSTRAP_MANIFEST.release,
      manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
      [mode === 'APPLIED' ? 'appliedAt' : 'repairedAt']:
        new Date().toISOString(),
    };
  }

  private transactionOptions() {
    return {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: 15_000,
      timeout: 120_000,
    } as const;
  }

  private requiredId(ids: Record<string, string>, code: string): string {
    const id = ids[code];
    if (id === undefined) throw new Error(`CATALOG_ID_MISSING:${code}`);
    return id;
  }

  private validRulesOrNull(value: unknown): PricingRules | null {
    try {
      return validatePricingRules(value);
    } catch {
      return null;
    }
  }

  private decimalEquals(value: string | undefined, expected: string): boolean {
    if (value === undefined) return false;
    try {
      return new Prisma.Decimal(value).equals(expected);
    } catch {
      return false;
    }
  }

  private record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private stringOrNull(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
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
