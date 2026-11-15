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
  OrderMediaType,
  PricingConfigurationStatus,
  ToolType,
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

interface InitialCatalogDefinition {
  tools: Array<{
    code: string;
    displayName: string;
    type: ToolType;
    color: string;
    variant: string | null;
    sortOrder: number;
    chargesByCategory: Record<string, string>;
  }>;
  media: Array<{
    code: string;
    displayName: string;
    kind: 'SEPARATE_SHEETS';
    requiresMeeting: false;
    priceKgs: string;
  }>;
}

const BUSINESS_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/u;
const MONEY_PATTERN = /^(0|[1-9]\d{0,15})(\.\d{1,2})?$/u;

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
    const initialCatalog = this.initialCatalogDefinition();
    const initialCatalogChecksum = checksum(
      initialCatalog ?? { configured: false },
    );
    return this.prisma.$transaction(
      async (transaction) => {
        await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK_KEY})`;
        const metadata = await transaction.systemMetadata.findUnique({
          where: { key: BOOTSTRAP_METADATA_KEY },
        });
        if (this.isCurrentRelease(metadata?.value, initialCatalogChecksum)) {
          return { changed: false, pricingPublished: false };
        }
        const admin = await transaction.user.upsert({
          where: { telegramId: adminTelegramId },
          create: { telegramId: adminTelegramId, role: UserRole.ADMIN },
          update: { role: UserRole.ADMIN },
        });
        const [tariffCount, toolCount, mediaCount, pricingCount] =
          await Promise.all([
            transaction.tariff.count(),
            transaction.tool.count(),
            transaction.mediaType.count(),
            transaction.pricingConfigurationVersion.count(),
          ]);
        const cleanBusinessCatalog =
          tariffCount === 0 &&
          toolCount === 0 &&
          mediaCount === 0 &&
          pricingCount === 0;
        if (cleanBusinessCatalog && initialCatalog === null) {
          throw new Error('CATALOG_INITIAL_STANDARD_NOT_CONFIGURED');
        }
        const effectiveAt =
          tariffCount === 0 ? INITIAL_EFFECTIVE_AT : new Date();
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

        const toolIds: Record<string, string> = {};
        for (const definition of initialCatalog?.tools ?? []) {
          const result = await this.reconcileTool(
            transaction,
            admin,
            definition,
          );
          toolIds[definition.code] = result.id;
          changed ||= result.changed;
        }
        const mediaIds: Record<string, string> = {};
        for (const definition of initialCatalog?.media ?? []) {
          const result = await this.reconcileMedia(
            transaction,
            admin,
            definition,
          );
          mediaIds[definition.code] = result.id;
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

        const pricingPublished =
          cleanBusinessCatalog && initialCatalog !== null
            ? await this.reconcilePricing(
                transaction,
                admin,
                tariffVersionIds,
                systemProfileIds,
                toolIds,
                mediaIds,
                initialCatalog,
              )
            : false;
        changed ||= pricingPublished;
        const retiredLegacyEvents = await transaction.outboxMessage.updateMany({
          where: {
            processedAt: null,
            eventType: {
              in: [
                'invoice.issued.v1',
                'payment.submitted.v1',
                'payment.rejected.v1',
                'compilation.completed.v1',
                'production.completed.v1',
              ],
            },
          },
          data: {
            processedAt: new Date(),
            lastErrorCode: 'LEGACY_EVENT_RETIRED',
          },
        });
        if (retiredLegacyEvents.count > 0) {
          await transaction.adminAuditEvent.create({
            data: {
              actorUserId: admin.id,
              action: 'LEGACY_OUTBOX_EVENTS_RETIRED',
              entityType: 'SystemMetadata',
              entityId: BOOTSTRAP_METADATA_KEY,
              metadata: {
                release: CATALOG_BOOTSTRAP_MANIFEST.release,
                count: retiredLegacyEvents.count,
                eventTypes: [
                  'invoice.issued.v1',
                  'payment.submitted.v1',
                  'payment.rejected.v1',
                  'compilation.completed.v1',
                  'production.completed.v1',
                ],
              },
            },
          });
          changed = true;
        }
        await transaction.systemMetadata.upsert({
          where: { key: BOOTSTRAP_METADATA_KEY },
          create: {
            key: BOOTSTRAP_METADATA_KEY,
            value: {
              release: CATALOG_BOOTSTRAP_MANIFEST.release,
              manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
              initialCatalogChecksum,
              appliedAt: new Date().toISOString(),
              pricingPublished,
            },
          },
          update: {
            value: {
              release: CATALOG_BOOTSTRAP_MANIFEST.release,
              manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
              initialCatalogChecksum,
              appliedAt: new Date().toISOString(),
              pricingPublished,
            },
          },
        });
        return { changed, pricingPublished };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 15_000,
        timeout: 120_000,
      },
    );
  }

  releaseIdentity(): {
    release: string;
    manifestChecksum: string;
    initialCatalogChecksum: string;
  } {
    return {
      release: CATALOG_BOOTSTRAP_MANIFEST.release,
      manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
      initialCatalogChecksum: checksum(
        this.initialCatalogDefinition() ?? { configured: false },
      ),
    };
  }

  private async reconcileTariff(
    transaction: Prisma.TransactionClient,
    admin: User,
    definition: (typeof CATALOG_BOOTSTRAP_MANIFEST.tariffs)[number],
    effectiveAt: Date,
  ): Promise<{ id: string; changed: boolean }> {
    const existingTariff = await transaction.tariff.findUnique({
      where: { code: definition.code },
    });
    const tariff =
      existingTariff ??
      (await transaction.tariff.create({
        data: { code: definition.code, isActive: true },
      }));
    const current = await transaction.tariffVersion.findFirst({
      where: {
        tariffId: tariff.id,
        validFrom: { lte: effectiveAt },
        OR: [{ validTo: null }, { validTo: { gt: effectiveAt } }],
      },
      orderBy: { version: 'desc' },
    });
    if (current !== null) {
      return { id: current.id, changed: false };
    }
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

  private async reconcileTool(
    transaction: Prisma.TransactionClient,
    admin: User,
    definition: InitialCatalogDefinition['tools'][number],
  ): Promise<{ id: string; changed: boolean }> {
    const existing = await transaction.tool.findUnique({
      where: { code: definition.code },
    });
    if (existing !== null) return { id: existing.id, changed: false };
    const created = await transaction.tool.create({
      data: {
        code: definition.code,
        displayName: definition.displayName,
        type: definition.type,
        color: definition.color,
        variant: definition.variant,
        sortOrder: definition.sortOrder,
        isActive: true,
      },
    });
    await transaction.adminAuditEvent.create({
      data: {
        actorUserId: admin.id,
        action: 'CATALOG_BOOTSTRAP_TOOL_CREATED',
        entityType: 'Tool',
        entityId: created.id,
        metadata: {
          release: CATALOG_BOOTSTRAP_MANIFEST.release,
          code: created.code,
        },
      },
    });
    return { id: created.id, changed: true };
  }

  private async reconcileMedia(
    transaction: Prisma.TransactionClient,
    admin: User,
    definition: InitialCatalogDefinition['media'][number],
  ): Promise<{ id: string; changed: boolean }> {
    const existing = await transaction.mediaType.findUnique({
      where: { code: definition.code },
    });
    if (existing !== null) return { id: existing.id, changed: false };
    const created = await transaction.mediaType.create({
      data: {
        code: definition.code,
        displayName: definition.displayName,
        kind: definition.kind,
        requiresMeeting: definition.requiresMeeting,
        metadata: {},
        isActive: true,
      },
    });
    await transaction.adminAuditEvent.create({
      data: {
        actorUserId: admin.id,
        action: 'CATALOG_BOOTSTRAP_MEDIA_CREATED',
        entityType: 'MediaType',
        entityId: created.id,
        metadata: {
          release: CATALOG_BOOTSTRAP_MANIFEST.release,
          code: created.code,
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
    toolIds: Record<string, string>,
    mediaIds: Record<string, string>,
    initialCatalog: InitialCatalogDefinition,
  ): Promise<boolean> {
    const published = await transaction.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      orderBy: { version: 'desc' },
    });
    if (published !== null) return false;
    const base: PricingRules = {
      schemaVersion: 1,
      quoteValidityMinutes:
        CATALOG_BOOTSTRAP_MANIFEST.defaultQuoteValidityMinutes,
      tariffPricesByVersion: {},
      roundingPolicy: CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy,
    };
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
      toolChargesByToolAndCategory: Object.fromEntries(
        initialCatalog.tools.flatMap((definition) => {
          const toolId = toolIds[definition.code];
          if (toolId === undefined) throw new Error('TOOL_ID_MISSING');
          return Object.entries(definition.chargesByCategory).map(
            ([category, price]) => [`${toolId}:${category}`, price],
          );
        }),
      ),
      mediaPrices: Object.fromEntries(
        initialCatalog.media.map((definition) => {
          const mediaId = mediaIds[definition.code];
          if (mediaId === undefined) throw new Error('MEDIA_ID_MISSING');
          return [mediaId, definition.priceKgs];
        }),
      ),
    });
    const nextChecksum = checksum(rules);
    await this.pricingConfiguration.validateCatalogReferences(
      rules,
      transaction,
    );
    const highest = await transaction.pricingConfigurationVersion.aggregate({
      _max: { version: true },
    });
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

  private isCurrentRelease(
    value: unknown,
    initialCatalogChecksum: string,
  ): boolean {
    return (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).release ===
        CATALOG_BOOTSTRAP_MANIFEST.release &&
      (value as Record<string, unknown>).manifestChecksum ===
        CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM &&
      (value as Record<string, unknown>).initialCatalogChecksum ===
        initialCatalogChecksum
    );
  }

  private initialCatalogDefinition(): InitialCatalogDefinition | null {
    const required = {
      code: this.config.get('CATALOG_INITIAL_TOOL_CODE', { infer: true }),
      displayName: this.config.get('CATALOG_INITIAL_TOOL_DISPLAY_NAME', {
        infer: true,
      }),
      type: this.config.get('CATALOG_INITIAL_TOOL_TYPE', { infer: true }),
      color: this.config.get('CATALOG_INITIAL_TOOL_COLOR', { infer: true }),
      mainText: this.config.get('CATALOG_INITIAL_TOOL_MAIN_TEXT_PRICE_KGS', {
        infer: true,
      }),
      headings: this.config.get('CATALOG_INITIAL_TOOL_HEADINGS_PRICE_KGS', {
        infer: true,
      }),
      labels: this.config.get('CATALOG_INITIAL_TOOL_LABELS_PRICE_KGS', {
        infer: true,
      }),
      emphasis: this.config.get('CATALOG_INITIAL_TOOL_EMPHASIS_PRICE_KGS', {
        infer: true,
      }),
      drawings: this.config.get('CATALOG_INITIAL_TOOL_DRAWINGS_PRICE_KGS', {
        infer: true,
      }),
      mediaCode: this.config.get('CATALOG_INITIAL_MEDIA_CODE', {
        infer: true,
      }),
      mediaDisplayName: this.config.get('CATALOG_INITIAL_MEDIA_DISPLAY_NAME', {
        infer: true,
      }),
      mediaPrice: this.config.get('CATALOG_INITIAL_MEDIA_PRICE_KGS', {
        infer: true,
      }),
    };
    const values = Object.values(required);
    if (values.every((value) => value === undefined)) return null;
    if (values.some((value) => value === undefined)) {
      throw new Error('CATALOG_INITIAL_STANDARD_NOT_CONFIGURED');
    }
    if (
      !BUSINESS_CODE_PATTERN.test(required.code!) ||
      !BUSINESS_CODE_PATTERN.test(required.mediaCode!) ||
      ![ToolType.PEN, ToolType.PENCIL].includes(required.type as ToolType) ||
      required.displayName!.length > 100 ||
      required.color!.length > 64 ||
      required.mediaDisplayName!.length > 100 ||
      [
        required.mainText,
        required.headings,
        required.labels,
        required.emphasis,
        required.drawings,
        required.mediaPrice,
      ].some((value) => !MONEY_PATTERN.test(value!))
    ) {
      throw new Error('CATALOG_INITIAL_STANDARD_INVALID');
    }
    return {
      tools: [
        {
          code: required.code!,
          displayName: required.displayName!,
          type: required.type as ToolType,
          color: required.color!,
          variant:
            this.config.get('CATALOG_INITIAL_TOOL_VARIANT', { infer: true }) ??
            null,
          sortOrder: 0,
          chargesByCategory: {
            MAIN_TEXT: required.mainText!,
            HEADINGS: required.headings!,
            LABELS: required.labels!,
            EMPHASIS: required.emphasis!,
            DRAWINGS: required.drawings!,
          },
        },
      ],
      media: [
        {
          code: required.mediaCode!,
          displayName: required.mediaDisplayName!,
          kind: OrderMediaType.SEPARATE_SHEETS,
          requiresMeeting: false,
          priceKgs: required.mediaPrice!,
        },
      ],
    };
  }
}
