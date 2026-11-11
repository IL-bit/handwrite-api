import { Injectable } from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import {
  HandwritingProfileStatus,
  HandwritingProfileType,
  PricingConfigurationStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';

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
    const pricing = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      orderBy: { version: 'desc' },
      select: { rules: true },
    });
    const rules = this.record(pricing?.rules);
    const prices = this.record(rules?.tariffPricesByVersion);
    const versionIds = Object.keys(prices ?? {});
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

  listAdminTariffs() {
    return this.prisma.tariff.findMany({
      include: {
        versions: { orderBy: { version: 'desc' }, take: 1 },
      },
      orderBy: { code: 'asc' },
      take: 20,
    });
  }

  listPricingTariffVersions() {
    return this.prisma.tariffVersion.findMany({
      where: {
        tariff: { isActive: true },
        validTo: null,
      },
      include: { tariff: true },
      orderBy: [{ tariff: { code: 'asc' } }, { version: 'desc' }],
      take: 20,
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

  listTools() {
    return this.prisma.tool.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { displayName: 'asc' }],
    });
  }

  listMediaTypes() {
    return this.prisma.mediaType.findMany({
      where: { isActive: true },
      orderBy: { displayName: 'asc' },
    });
  }

  listHandwritingProfiles(user: User) {
    return this.prisma.handwritingProfile.findMany({
      where: {
        status: HandwritingProfileStatus.ACTIVE,
        OR: [
          { type: HandwritingProfileType.PRESET, ownerId: null },
          { type: HandwritingProfileType.CUSTOM, ownerId: user.id },
        ],
      },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    });
  }

  private record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }
}
