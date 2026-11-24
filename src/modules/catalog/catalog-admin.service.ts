import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type {
  CreateMediaTypeInput,
  CreateTariffVersionInput,
  CreateToolInput,
} from './catalog.types.js';

const MONEY_PATTERN = /^(0|[1-9]\d{0,15})(\.\d{1,2})?$/u;
const CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/u;

@Injectable()
export class CatalogAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async createTariffVersion(actor: User, input: CreateTariffVersionInput) {
    this.assertAdmin(actor);
    this.assertText(input.displayName, 'displayName', 100);
    this.assertText(input.description, 'description', 1000);
    if (!MONEY_PATTERN.test(input.pricePerPageKgs)) {
      throw new BadRequestException('pricePerPageKgs is invalid');
    }
    if (
      !Number.isSafeInteger(input.includedDrawingCount) ||
      input.includedDrawingCount < 0
    ) {
      throw new BadRequestException('includedDrawingCount is invalid');
    }
    if (
      (input.includedDrawingCount === 0) !==
      (input.includedDrawingType === undefined)
    ) {
      throw new BadRequestException('included drawing rule is incomplete');
    }
    if (input.validFrom.getTime() < Date.now() - 60_000) {
      throw new BadRequestException('validFrom cannot be in the past');
    }

    return this.prisma.$transaction(
      async (transaction) => {
        const tariff = await transaction.tariff.upsert({
          where: { code: input.code },
          create: { code: input.code },
          update: {},
        });
        const current = await transaction.tariffVersion.findFirst({
          where: { tariffId: tariff.id, validTo: null },
          orderBy: { version: 'desc' },
        });
        if (current !== null && current.validFrom >= input.validFrom) {
          throw new ConflictException(
            'validFrom must follow the current version',
          );
        }
        if (current !== null) {
          await transaction.tariffVersion.update({
            where: { id: current.id },
            data: { validTo: input.validFrom },
          });
        }
        const version = await transaction.tariffVersion.create({
          data: {
            tariffId: tariff.id,
            version: (current?.version ?? 0) + 1,
            displayName: input.displayName.trim(),
            description: input.description.trim(),
            pricePerPageKgs: new Prisma.Decimal(input.pricePerPageKgs),
            includedDrawingType: input.includedDrawingType,
            includedDrawingCount: input.includedDrawingCount,
            validFrom: input.validFrom,
            createdByUserId: actor.id,
          },
          include: { tariff: true },
        });
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: actor.id,
            action: 'TARIFF_VERSION_CREATED',
            entityType: 'TariffVersion',
            entityId: version.id,
            metadata: { tariffCode: input.code, version: version.version },
          },
        });
        return version;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async setTariffActive(actor: User, tariffId: string, active: boolean) {
    this.assertAdmin(actor);
    return this.prisma.$transaction(async (transaction) => {
      const tariff = await transaction.tariff.findUnique({
        where: { id: tariffId },
      });
      if (tariff === null) throw new NotFoundException('Tariff not found');
      if (tariff.isActive === active) return tariff;
      if (
        active &&
        (await transaction.tariffVersion.count({
          where: { tariffId, validTo: null },
        })) === 0
      ) {
        throw new ConflictException('Tariff has no current version');
      }
      const updated = await transaction.tariff.update({
        where: { id: tariffId },
        data: { isActive: active },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: active ? 'TARIFF_ACTIVATED' : 'TARIFF_DEACTIVATED',
          entityType: 'Tariff',
          entityId: tariffId,
          metadata: {},
        },
      });
      return updated;
    });
  }

  async rescheduleFutureTariffVersion(
    actor: User,
    tariffVersionId: string,
    validFrom: Date,
  ) {
    this.assertAdmin(actor);
    if (!Number.isFinite(validFrom.getTime()) || validFrom <= new Date()) {
      throw new BadRequestException('validFrom must be in the future');
    }
    return this.prisma.$transaction(
      async (transaction) => {
        const version = await transaction.tariffVersion.findUnique({
          where: { id: tariffVersionId },
          include: { tariff: true },
        });
        if (version === null) {
          throw new NotFoundException('Tariff version not found');
        }
        if (version.validFrom <= new Date()) {
          throw new ConflictException('Only a future version can be moved');
        }
        const newer = await transaction.tariffVersion.findFirst({
          where: {
            tariffId: version.tariffId,
            version: { gt: version.version },
          },
        });
        if (newer !== null) {
          throw new ConflictException('Only the latest version can be moved');
        }
        const [orders, quotes, configurations, previous] = await Promise.all([
          transaction.order.count({ where: { tariffVersionId } }),
          transaction.priceQuote.count({ where: { tariffVersionId } }),
          transaction.pricingConfigurationVersion.findMany({
            where: { status: { in: ['DRAFT', 'PUBLISHED'] } },
            select: { rules: true },
          }),
          transaction.tariffVersion.findFirst({
            where: {
              tariffId: version.tariffId,
              version: { lt: version.version },
            },
            orderBy: { version: 'desc' },
          }),
        ]);
        if (
          orders > 0 ||
          quotes > 0 ||
          configurations.some((configuration) =>
            this.pricingContains(configuration.rules, tariffVersionId),
          )
        ) {
          throw new ConflictException(
            'Published or used tariff version cannot be moved',
          );
        }
        if (previous !== null && validFrom <= previous.validFrom) {
          throw new ConflictException(
            'validFrom must follow the previous version',
          );
        }
        const updated = await transaction.tariffVersion.updateMany({
          where: { id: version.id, validFrom: version.validFrom },
          data: { validFrom },
        });
        if (updated.count !== 1) {
          throw new ConflictException('Tariff version was changed');
        }
        if (previous !== null) {
          await transaction.tariffVersion.update({
            where: { id: previous.id },
            data: { validTo: validFrom },
          });
        }
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: actor.id,
            action: 'TARIFF_VERSION_RESCHEDULED',
            entityType: 'TariffVersion',
            entityId: version.id,
            metadata: {
              previousValidFrom: version.validFrom.toISOString(),
              validFrom: validFrom.toISOString(),
            },
          },
        });
        return transaction.tariffVersion.findUniqueOrThrow({
          where: { id: version.id },
          include: { tariff: true },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async createTool(actor: User, input: CreateToolInput) {
    this.assertAdmin(actor);
    this.assertCode(input.code);
    this.assertText(input.displayName, 'displayName', 100);
    this.assertText(input.color, 'color', 64);
    if (input.variant !== undefined)
      this.assertText(input.variant, 'variant', 64);
    return this.prisma.$transaction(async (transaction) => {
      const tool = await transaction.tool.create({
        data: {
          code: input.code,
          displayName: input.displayName.trim(),
          type: input.type,
          color: input.color.trim(),
          variant: input.variant?.trim(),
          sortOrder: input.sortOrder ?? 0,
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: 'TOOL_CREATED',
          entityType: 'Tool',
          entityId: tool.id,
          metadata: {
            code: tool.code,
            ...(input.operationId === undefined
              ? {}
              : { operationId: input.operationId }),
          },
        },
      });
      return tool;
    });
  }

  async setToolActive(actor: User, toolId: string, active: boolean) {
    this.assertAdmin(actor);
    await this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.tool.updateMany({
        where: { id: toolId },
        data: { isActive: active },
      });
      if (updated.count !== 1) throw new NotFoundException('Tool not found');
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: active ? 'TOOL_ACTIVATED' : 'TOOL_DEACTIVATED',
          entityType: 'Tool',
          entityId: toolId,
          metadata: {},
        },
      });
    });
  }

  async createMediaType(actor: User, input: CreateMediaTypeInput) {
    this.assertAdmin(actor);
    this.assertCode(input.code);
    this.assertText(input.displayName, 'displayName', 100);
    return this.prisma.$transaction(async (transaction) => {
      const media = await transaction.mediaType.create({
        data: {
          code: input.code,
          displayName: input.displayName.trim(),
          kind: input.kind,
          requiresMeeting: input.kind === 'CLIENT_NOTEBOOK',
          metadata: input.metadata ?? {},
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: 'MEDIA_TYPE_CREATED',
          entityType: 'MediaType',
          entityId: media.id,
          metadata: {
            code: media.code,
            ...(input.operationId === undefined
              ? {}
              : { operationId: input.operationId }),
          },
        },
      });
      return media;
    });
  }

  async setMediaTypeActive(actor: User, mediaTypeId: string, active: boolean) {
    this.assertAdmin(actor);
    await this.prisma.$transaction(async (transaction) => {
      const updated = await transaction.mediaType.updateMany({
        where: { id: mediaTypeId },
        data: { isActive: active },
      });
      if (updated.count !== 1)
        throw new NotFoundException('Media type not found');
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: active ? 'MEDIA_TYPE_ACTIVATED' : 'MEDIA_TYPE_DEACTIVATED',
          entityType: 'MediaType',
          entityId: mediaTypeId,
          metadata: {},
        },
      });
    });
  }

  async setMediaTypeKind(
    actor: User,
    mediaTypeId: string,
    kind: 'SEPARATE_SHEETS' | 'CLIENT_NOTEBOOK',
  ) {
    this.assertAdmin(actor);
    return this.prisma.$transaction(async (transaction) => {
      const media = await transaction.mediaType.update({
        where: { id: mediaTypeId },
        data: {
          kind,
          requiresMeeting: kind === 'CLIENT_NOTEBOOK',
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: 'MEDIA_TYPE_KIND_CHANGED',
          entityType: 'MediaType',
          entityId: media.id,
          metadata: { kind },
        },
      });
      return media;
    });
  }

  async createPresetHandwriting(
    actor: User,
    name: string,
    previewStorageKey?: string,
  ) {
    this.assertAdmin(actor);
    this.assertText(name, 'name', 100);
    const formatVersion = 1;
    return this.prisma.$transaction(async (transaction) => {
      const profile = await transaction.handwritingProfile.create({
        data: {
          type: HandwritingProfileType.PRESET,
          name: name.trim(),
          formatVersion,
          previewStorageKey,
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: 'HANDWRITING_PRESET_CREATED',
          entityType: 'HandwritingProfile',
          entityId: profile.id,
          metadata: { formatVersion },
        },
      });
      return profile;
    });
  }

  async setHandwritingStatus(
    actor: User,
    profileId: string,
    status: HandwritingProfileStatus,
  ) {
    this.assertAdmin(actor);
    await this.prisma.$transaction(async (transaction) => {
      if (
        status === HandwritingProfileStatus.ACTIVE &&
        (await transaction.handwritingAsset.count({
          where: {
            profileId,
            status: HandwritingAssetStatus.ACTIVE,
            profile: { formatVersion: { equals: 1 } },
          },
        })) !== 1
      ) {
        throw new ConflictException(
          'A compatible active handwriting asset is required',
        );
      }
      const updated = await transaction.handwritingProfile.updateMany({
        where: { id: profileId, deletedAt: null },
        data: { status },
      });
      if (updated.count !== 1) {
        throw new NotFoundException('Handwriting profile not found');
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: 'HANDWRITING_STATUS_CHANGED',
          entityType: 'HandwritingProfile',
          entityId: profileId,
          metadata: { status },
        },
      });
    });
  }

  private assertAdmin(actor: User): void {
    if (actor.role !== UserRole.ADMIN || actor.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }

  private assertCode(value: string): void {
    if (!CODE_PATTERN.test(value))
      throw new BadRequestException('code is invalid');
  }

  private assertText(value: string, field: string, max: number): void {
    const length = [...value.trim()].length;
    if (length === 0 || length > max) {
      throw new BadRequestException(`${field} is invalid`);
    }
  }

  private pricingContains(value: unknown, tariffVersionId: string): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    const prices = (value as Record<string, unknown>).tariffPricesByVersion;
    return (
      typeof prices === 'object' &&
      prices !== null &&
      !Array.isArray(prices) &&
      tariffVersionId in prices
    );
  }
}
