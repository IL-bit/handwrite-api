import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  ContentCategory,
  OrderMediaType,
  ToolType,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { PricingConfigurationService } from '../pricing/pricing-configuration.service.js';
import { CatalogAdminService } from './catalog-admin.service.js';

export const SUPPORTED_TOOL_PRICING_CATEGORIES = [
  ContentCategory.MAIN_TEXT,
  ContentCategory.HEADINGS,
  ContentCategory.EMPHASIS,
] as const;

const MONEY_PATTERN = /^(0|[1-9]\d{0,6})(?:[.,]\d{1,2})?$/u;
const MAX_SURCHARGE_KGS = new Prisma.Decimal('1000000');

export type CatalogPricingCreationState =
  | 'CREATED_WITH_DRAFT_PRICE'
  | 'CREATED_PRICE_PENDING_RETRY'
  | 'ALREADY_CREATED_WITH_SAME_RULE'
  | 'CONFLICTING_CODE';

interface BaseInput {
  code: string;
  displayName: string;
  operationId: string;
}

export interface CreateToolWithPricingInput extends BaseInput {
  type: ToolType;
  color: string;
  variant?: string;
  charges: Record<(typeof SUPPORTED_TOOL_PRICING_CATEGORIES)[number], string>;
}

export interface CreateMediaWithPricingInput extends BaseInput {
  kind: OrderMediaType;
  requiresMeeting: boolean;
  priceKgs: string;
}

export interface CatalogPricingCreationResult<T> {
  state: CatalogPricingCreationState;
  item: T | null;
  draftVersion: number;
}

@Injectable()
export class CatalogPricingAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogAdminService,
    private readonly pricing: PricingConfigurationService,
  ) {}

  async createTool(
    actor: User,
    input: CreateToolWithPricingInput,
  ): Promise<
    CatalogPricingCreationResult<
      Awaited<ReturnType<CatalogAdminService['createTool']>>
    >
  > {
    this.assertOperationId(input.operationId);
    const charges = Object.fromEntries(
      SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) => [
        category,
        this.money(input.charges[category]),
      ]),
    ) as CreateToolWithPricingInput['charges'];
    const draft = await this.pricing.createDraft(actor);
    let tool = await this.prisma.tool.findUnique({
      where: { code: input.code },
    });
    if (tool !== null && !this.sameTool(tool, input)) {
      return {
        state: 'CONFLICTING_CODE',
        item: tool,
        draftVersion: draft.version,
      };
    }
    if (tool === null) {
      try {
        tool = await this.catalog.createTool(actor, {
          code: input.code,
          displayName: input.displayName,
          type: input.type,
          color: input.color,
          variant: input.variant,
          operationId: input.operationId,
        });
      } catch (error) {
        if (!this.isUniqueConstraintError(error)) throw error;
        tool = await this.prisma.tool.findUnique({
          where: { code: input.code },
        });
        if (tool === null || !this.sameTool(tool, input)) throw error;
      }
    }
    const rules = this.record(draft.rules);
    const current = this.record(rules?.toolChargesByToolAndCategory);
    const alreadyConfigured = SUPPORTED_TOOL_PRICING_CATEGORIES.every(
      (category) =>
        this.moneyValue(current?.[`${tool.id}:${category}`]) ===
        charges[category],
    );
    if (alreadyConfigured) {
      return {
        state: 'ALREADY_CREATED_WITH_SAME_RULE',
        item: tool,
        draftVersion: draft.version,
      };
    }
    try {
      await this.pricing.setToolCharges(
        actor,
        draft.id,
        tool.id,
        charges,
        input.operationId,
      );
      return {
        state: 'CREATED_WITH_DRAFT_PRICE',
        item: tool,
        draftVersion: draft.version,
      };
    } catch {
      await this.recordPending(
        actor,
        tool.id,
        tool.displayName,
        draft.version,
        input.operationId,
      );
      return {
        state: 'CREATED_PRICE_PENDING_RETRY',
        item: tool,
        draftVersion: draft.version,
      };
    }
  }

  async createMedia(
    actor: User,
    input: CreateMediaWithPricingInput,
  ): Promise<
    CatalogPricingCreationResult<
      Awaited<ReturnType<CatalogAdminService['createMediaType']>>
    >
  > {
    this.assertOperationId(input.operationId);
    const priceKgs = this.money(input.priceKgs);
    const draft = await this.pricing.createDraft(actor);
    let media = await this.prisma.mediaType.findUnique({
      where: { code: input.code },
    });
    if (media !== null && !this.sameMedia(media, input)) {
      return {
        state: 'CONFLICTING_CODE',
        item: media,
        draftVersion: draft.version,
      };
    }
    if (media === null) {
      try {
        media = await this.catalog.createMediaType(actor, {
          code: input.code,
          displayName: input.displayName,
          kind: input.kind,
          requiresMeeting: input.requiresMeeting,
          operationId: input.operationId,
        });
      } catch (error) {
        if (!this.isUniqueConstraintError(error)) throw error;
        media = await this.prisma.mediaType.findUnique({
          where: { code: input.code },
        });
        if (media === null || !this.sameMedia(media, input)) throw error;
      }
    }
    const current = this.record(this.record(draft.rules)?.mediaPrices);
    if (this.moneyValue(current?.[media.id]) === priceKgs) {
      return {
        state: 'ALREADY_CREATED_WITH_SAME_RULE',
        item: media,
        draftVersion: draft.version,
      };
    }
    try {
      await this.pricing.setMediaPrice(
        actor,
        draft.id,
        media.id,
        priceKgs,
        input.operationId,
      );
      return {
        state: 'CREATED_WITH_DRAFT_PRICE',
        item: media,
        draftVersion: draft.version,
      };
    } catch {
      await this.recordPending(
        actor,
        media.id,
        media.displayName,
        draft.version,
        input.operationId,
      );
      return {
        state: 'CREATED_PRICE_PENDING_RETRY',
        item: media,
        draftVersion: draft.version,
      };
    }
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

  private moneyValue(value: unknown): string | null {
    return typeof value === 'string'
      ? new Prisma.Decimal(value).toString()
      : null;
  }

  private assertOperationId(value: string): void {
    if (value.length < 1 || value.length > 100) {
      throw new BadRequestException('operationId is invalid');
    }
  }

  private sameTool(
    tool: {
      displayName: string;
      type: ToolType;
      color: string;
      variant: string | null;
    },
    input: CreateToolWithPricingInput,
  ): boolean {
    return (
      tool.displayName === input.displayName.trim() &&
      tool.type === input.type &&
      tool.color === input.color.trim() &&
      tool.variant === (input.variant?.trim() ?? null)
    );
  }

  private sameMedia(
    media: {
      displayName: string;
      requiresMeeting: boolean;
      kind: OrderMediaType | null;
    },
    input: CreateMediaWithPricingInput,
  ): boolean {
    return (
      media.displayName === input.displayName.trim() &&
      media.kind === input.kind &&
      media.requiresMeeting === (input.kind === OrderMediaType.CLIENT_NOTEBOOK)
    );
  }

  private async recordPending(
    actor: User,
    itemId: string,
    itemName: string,
    draftVersion: number,
    operationId: string,
  ): Promise<void> {
    await Promise.all([
      this.prisma.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: 'CATALOG_PRICE_PENDING',
          entityType: 'CatalogItem',
          entityId: itemId,
          metadata: { operationId, draftVersion },
        },
      }),
      this.prisma.botNotification.upsert({
        where: { idempotencyKey: `catalog-price-pending:${operationId}` },
        create: {
          userId: actor.id,
          type: 'CATALOG_READINESS_ALERT',
          idempotencyKey: `catalog-price-pending:${operationId}`,
          payload: {
            ready: true,
            issues: [
              {
                code: 'CATALOG_PRICE_PENDING',
                severity: 'WARNING',
                title: `«${itemName}»: доплата не сохранена`,
                repairAction: 'admin:pricing:draft',
                repairLabel: '📝 Открыть изменения прайса',
              },
            ],
          },
        },
        update: {},
      }),
    ]);
  }

  private record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'P2002'
    );
  }
}
