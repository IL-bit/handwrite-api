import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  ContentCategory,
  OrderMediaType,
  PricingConfigurationStatus,
  ToolType,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { checksum, validatePricingRules } from '../pricing/pricing-rules.js';
import { PricingConfigurationService } from '../pricing/pricing-configuration.service.js';
import { CatalogQueryService } from './catalog-query.service.js';

const TOOL_PRICING_CATEGORY_SET = {
  [ContentCategory.MAIN_TEXT]: true,
  [ContentCategory.HEADINGS]: true,
  [ContentCategory.LABELS]: true,
  [ContentCategory.EMPHASIS]: true,
  [ContentCategory.DRAWINGS]: true,
} satisfies Record<ContentCategory, true>;

export const SUPPORTED_TOOL_PRICING_CATEGORIES = Object.keys(
  TOOL_PRICING_CATEGORY_SET,
) as ContentCategory[];

const MONEY_PATTERN = /^(0|[1-9]\d{0,6})(?:[.,]\d{1,2})?$/u;
const MAX_SURCHARGE_KGS = new Prisma.Decimal('1000000');

export type CatalogPricingCreationState =
  | 'CREATED_ACTIVE_AND_PUBLISHED'
  | 'ADDED_TO_DRAFT'
  | 'ALREADY_CREATED_WITH_SAME_RULE'
  | 'CONFLICTING_CODE';

/**
 * PUBLISH — create the item and publish its price immediately; refuses when an
 * unrelated draft exists so foreign changes are never published implicitly.
 * DRAFT — add the item price to the existing draft without publishing it.
 */
export type CatalogPricingTarget = 'PUBLISH' | 'DRAFT';

interface BaseInput {
  code: string;
  displayName: string;
  operationId: string;
  itemId?: string;
  target?: CatalogPricingTarget;
}

export interface CreateToolWithPricingInput extends BaseInput {
  type: ToolType;
  color: string;
  variant?: string;
  charges: Record<ContentCategory, string>;
}

export interface CreateMediaWithPricingInput extends BaseInput {
  kind: OrderMediaType;
  requiresMeeting: boolean;
  priceKgs: string;
}

export interface CatalogPricingCreationResult<T> {
  state: CatalogPricingCreationState;
  item: T | null;
  /** Published pricing version, or the draft version for ADDED_TO_DRAFT. */
  publishedVersion: number;
}

@Injectable()
export class CatalogPricingAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingConfigurationService,
    private readonly query: CatalogQueryService,
  ) {}

  async createTool(
    actor: User,
    input: CreateToolWithPricingInput,
  ): Promise<
    CatalogPricingCreationResult<
      NonNullable<Awaited<ReturnType<CatalogQueryService['getAdminTool']>>>
    >
  > {
    this.assertAdmin(actor);
    this.assertOperationId(input.operationId);
    const normalized = {
      code: this.code(input.code),
      displayName: this.text(input.displayName, 'displayName', 100),
      type: input.type,
      color: this.text(input.color, 'color', 64),
      variant:
        input.variant === undefined
          ? null
          : this.text(input.variant, 'variant', 64),
      charges: Object.fromEntries(
        SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) => [
          category,
          this.money(input.charges[category]),
        ]),
      ) as Record<ContentCategory, string>,
      itemId: input.itemId ?? null,
      target: input.target ?? 'PUBLISH',
    };
    const payloadChecksum = checksum({ kind: 'tool', ...normalized });
    const result = await this.prisma.$transaction(
      async (transaction) => {
        await this.lockOperation(transaction, input.operationId);
        const previous = await this.previousOperation(
          transaction,
          input.operationId,
          'tool',
          payloadChecksum,
        );
        if (previous !== null) {
          return {
            state: 'ALREADY_CREATED_WITH_SAME_RULE' as const,
            item: await transaction.tool.findUniqueOrThrow({
              where: { id: previous.itemId },
            }),
            publishedVersion: previous.publishedVersion,
          };
        }
        const existing = await transaction.tool.findUnique({
          where: { code: normalized.code },
        });
        if (
          (normalized.itemId !== null && existing?.id !== normalized.itemId) ||
          (normalized.itemId === null &&
            existing !== null &&
            !this.sameTool(existing, normalized))
        ) {
          return {
            state: 'CONFLICTING_CODE' as const,
            item: existing,
            publishedVersion: 0,
          };
        }
        const item =
          existing === null
            ? await transaction.tool.create({
                data: {
                  code: normalized.code,
                  displayName: normalized.displayName,
                  type: normalized.type,
                  color: normalized.color,
                  variant: normalized.variant,
                  isActive: true,
                },
              })
            : await transaction.tool.update({
                where: { id: existing.id },
                data: {
                  displayName: normalized.displayName,
                  type: normalized.type,
                  color: normalized.color,
                  variant: normalized.variant,
                  isActive: true,
                },
              });
        const published = await this.applyCatalogChange(
          transaction,
          actor,
          normalized.target,
          (rules) => {
            const charges = this.ruleMap(rules.toolChargesByToolAndCategory);
            for (const category of SUPPORTED_TOOL_PRICING_CATEGORIES) {
              charges[`${item.id}:${category}`] = normalized.charges[category];
            }
            rules.toolChargesByToolAndCategory = charges;
          },
        );
        await this.recordOperation(
          transaction,
          actor,
          input.operationId,
          'tool',
          payloadChecksum,
          item.id,
          published.version,
          normalized.target,
        );
        return {
          state:
            normalized.target === 'DRAFT'
              ? ('ADDED_TO_DRAFT' as const)
              : ('CREATED_ACTIVE_AND_PUBLISHED' as const),
          item: { ...item, isActive: true },
          publishedVersion: published.version,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 15_000,
        timeout: 30_000,
      },
    );
    if (
      result.state !== 'CONFLICTING_CODE' &&
      result.state !== 'ADDED_TO_DRAFT' &&
      normalized.target === 'PUBLISH' &&
      result.item !== null
    ) {
      const visibleByCategory = await Promise.all(
        SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) =>
          this.query.listPricedTools(category),
        ),
      );
      if (
        visibleByCategory.some(
          (tools) => !tools.some((tool) => tool.id === result.item?.id),
        )
      ) {
        throw new ConflictException('CATALOG_POST_COMMIT_VISIBILITY_FAILED');
      }
    }
    return result;
  }

  async createMedia(
    actor: User,
    input: CreateMediaWithPricingInput,
  ): Promise<
    CatalogPricingCreationResult<
      NonNullable<Awaited<ReturnType<CatalogQueryService['getAdminMediaType']>>>
    >
  > {
    this.assertAdmin(actor);
    this.assertOperationId(input.operationId);
    const normalized = {
      code: this.code(input.code),
      displayName: this.text(input.displayName, 'displayName', 100),
      kind: input.kind,
      requiresMeeting: input.kind === OrderMediaType.CLIENT_NOTEBOOK,
      priceKgs: this.money(input.priceKgs),
      itemId: input.itemId ?? null,
      target: input.target ?? 'PUBLISH',
    };
    const payloadChecksum = checksum({ entity: 'media', ...normalized });
    const result = await this.prisma.$transaction(
      async (transaction) => {
        await this.lockOperation(transaction, input.operationId);
        const previous = await this.previousOperation(
          transaction,
          input.operationId,
          'media',
          payloadChecksum,
        );
        if (previous !== null) {
          return {
            state: 'ALREADY_CREATED_WITH_SAME_RULE' as const,
            item: await transaction.mediaType.findUniqueOrThrow({
              where: { id: previous.itemId },
            }),
            publishedVersion: previous.publishedVersion,
          };
        }
        const existing = await transaction.mediaType.findUnique({
          where: { code: normalized.code },
        });
        if (
          (normalized.itemId !== null && existing?.id !== normalized.itemId) ||
          (normalized.itemId === null &&
            existing !== null &&
            !this.sameMedia(existing, normalized))
        ) {
          return {
            state: 'CONFLICTING_CODE' as const,
            item: existing,
            publishedVersion: 0,
          };
        }
        const item =
          existing === null
            ? await transaction.mediaType.create({
                data: {
                  code: normalized.code,
                  displayName: normalized.displayName,
                  kind: normalized.kind,
                  requiresMeeting: normalized.requiresMeeting,
                  metadata: {},
                  isActive: true,
                },
              })
            : await transaction.mediaType.update({
                where: { id: existing.id },
                data: {
                  displayName: normalized.displayName,
                  kind: normalized.kind,
                  requiresMeeting: normalized.requiresMeeting,
                  isActive: true,
                },
              });
        const published = await this.applyCatalogChange(
          transaction,
          actor,
          normalized.target,
          (rules) => {
            const prices = this.ruleMap(rules.mediaPrices);
            prices[item.id] = normalized.priceKgs;
            rules.mediaPrices = prices;
          },
        );
        await this.recordOperation(
          transaction,
          actor,
          input.operationId,
          'media',
          payloadChecksum,
          item.id,
          published.version,
          normalized.target,
        );
        return {
          state:
            normalized.target === 'DRAFT'
              ? ('ADDED_TO_DRAFT' as const)
              : ('CREATED_ACTIVE_AND_PUBLISHED' as const),
          item: { ...item, isActive: true },
          publishedVersion: published.version,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 15_000,
        timeout: 30_000,
      },
    );
    if (
      result.state !== 'CONFLICTING_CODE' &&
      result.state !== 'ADDED_TO_DRAFT' &&
      normalized.target === 'PUBLISH' &&
      result.item !== null
    ) {
      const visible = await this.query.listPricedMediaTypes();
      if (!visible.some((media) => media.id === result.item?.id)) {
        throw new ConflictException('CATALOG_POST_COMMIT_VISIBILITY_FAILED');
      }
    }
    return result;
  }

  private async applyCatalogChange(
    transaction: Prisma.TransactionClient,
    actor: User,
    target: CatalogPricingTarget,
    mutate: (rules: Record<string, unknown>) => void,
  ) {
    const draft = await transaction.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.DRAFT },
      orderBy: { version: 'desc' },
    });
    if (target === 'DRAFT') {
      if (draft === null)
        throw new ConflictException('CATALOG_DRAFT_NOT_FOUND');
      const next = structuredClone(draft.rules) as Record<string, unknown>;
      mutate(next);
      const rules = validatePricingRules(next);
      await this.pricing.validateCatalogReferences(rules, transaction);
      return transaction.pricingConfigurationVersion.update({
        where: { id: draft.id },
        data: {
          rules: rules as unknown as Prisma.InputJsonValue,
          checksum: checksum(rules),
        },
      });
    }
    if (draft !== null) {
      throw new ConflictException('CATALOG_UNRELATED_DRAFT_REQUIRED');
    }
    const published = await transaction.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      orderBy: { version: 'desc' },
    });
    if (published === null) {
      throw new ConflictException('PUBLISHED_PRICING_REQUIRED');
    }
    const next = structuredClone(published.rules) as Record<string, unknown>;
    mutate(next);
    const rules = validatePricingRules(next);
    await this.pricing.validateCatalogReferences(rules, transaction);
    const highest = await transaction.pricingConfigurationVersion.aggregate({
      _max: { version: true },
    });
    await transaction.pricingConfigurationVersion.updateMany({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      data: { status: PricingConfigurationStatus.RETIRED },
    });
    return transaction.pricingConfigurationVersion.create({
      data: {
        version: (highest._max.version ?? 0) + 1,
        status: PricingConfigurationStatus.PUBLISHED,
        rules: rules as unknown as Prisma.InputJsonValue,
        checksum: checksum(rules),
        createdByUserId: actor.id,
        publishedByUserId: actor.id,
        publishedAt: new Date(),
      },
    });
  }

  private async lockOperation(
    transaction: Prisma.TransactionClient,
    operationId: string,
  ): Promise<void> {
    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${operationId}, 0))`;
  }

  private async previousOperation(
    transaction: Prisma.TransactionClient,
    operationId: string,
    kind: 'tool' | 'media',
    payloadChecksum: string,
  ): Promise<{ itemId: string; publishedVersion: number } | null> {
    const marker = await transaction.systemMetadata.findUnique({
      where: { key: `catalog-operation:${operationId}` },
    });
    if (marker === null) return null;
    const value = this.ruleMap(marker.value);
    if (value.kind !== kind || value.payloadChecksum !== payloadChecksum) {
      throw new ConflictException('OPERATION_ID_PAYLOAD_CONFLICT');
    }
    if (
      typeof value.itemId !== 'string' ||
      !Number.isSafeInteger(value.publishedVersion)
    ) {
      throw new ConflictException('OPERATION_ID_STATE_INVALID');
    }
    return {
      itemId: value.itemId,
      publishedVersion: Number(value.publishedVersion),
    };
  }

  private async recordOperation(
    transaction: Prisma.TransactionClient,
    actor: User,
    operationId: string,
    kind: 'tool' | 'media',
    payloadChecksum: string,
    itemId: string,
    publishedVersion: number,
    target: CatalogPricingTarget,
  ): Promise<void> {
    await transaction.adminAuditEvent.create({
      data: {
        actorUserId: actor.id,
        action:
          target === 'DRAFT'
            ? 'CATALOG_ITEM_ADDED_TO_DRAFT'
            : 'CATALOG_ITEM_CREATED_AND_PUBLISHED',
        entityType: kind === 'tool' ? 'Tool' : 'MediaType',
        entityId: itemId,
        metadata: {
          operationId,
          payloadChecksum,
          publishedVersion,
        },
      },
    });
    await transaction.systemMetadata.create({
      data: {
        key: `catalog-operation:${operationId}`,
        value: { kind, payloadChecksum, itemId, publishedVersion },
      },
    });
  }

  private money(value: string | undefined): string {
    if (value === undefined || !MONEY_PATTERN.test(value)) {
      throw new BadRequestException('Доплата указана неверно');
    }
    const normalized = new Prisma.Decimal(value.replace(',', '.'));
    if (normalized.gt(MAX_SURCHARGE_KGS)) {
      throw new BadRequestException('Доплата превышает 1 000 000 сом');
    }
    return normalized.toString();
  }

  private code(value: string): string {
    if (!/^[A-Z][A-Z0-9_]{1,63}$/u.test(value)) {
      throw new BadRequestException('code is invalid');
    }
    return value;
  }

  private text(value: string, field: string, maximum: number): string {
    const normalized = value.trim();
    if (normalized.length === 0 || [...normalized].length > maximum) {
      throw new BadRequestException(`${field} is invalid`);
    }
    return normalized;
  }

  private assertOperationId(value: string): void {
    if (value.length < 1 || value.length > 100) {
      throw new BadRequestException('operationId is invalid');
    }
  }

  private assertAdmin(actor: User): void {
    if (actor.role !== UserRole.ADMIN || actor.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }

  private sameTool(
    tool: {
      displayName: string;
      type: ToolType;
      color: string;
      variant: string | null;
    },
    input: {
      displayName: string;
      type: ToolType;
      color: string;
      variant: string | null;
    },
  ): boolean {
    return (
      tool.displayName === input.displayName &&
      tool.type === input.type &&
      tool.color === input.color &&
      tool.variant === input.variant
    );
  }

  private sameMedia(
    media: {
      displayName: string;
      requiresMeeting: boolean;
      kind: OrderMediaType | null;
    },
    input: {
      displayName: string;
      requiresMeeting: boolean;
      kind: OrderMediaType;
    },
  ): boolean {
    return (
      media.displayName === input.displayName &&
      media.kind === input.kind &&
      media.requiresMeeting === input.requiresMeeting
    );
  }

  private ruleMap(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : {};
  }
}
