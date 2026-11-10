import { Injectable } from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import {
  HandwritingProfileStatus,
  HandwritingProfileType,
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
}
