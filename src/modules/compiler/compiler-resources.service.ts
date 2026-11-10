import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, User } from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { sha256, stableJson } from './compiler-configuration.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';

@Injectable()
export class CompilerResourcesService {
  constructor(private readonly prisma: PrismaService) {}

  async installPrototypeAsset(admin: User, profileId: string) {
    if (admin.role !== UserRole.ADMIN) {
      throw new ForbiddenException('Admin access required');
    }
    const profile = await this.prisma.handwritingProfile.findUnique({
      where: { id: profileId },
    });
    if (
      profile === null ||
      profile.type !== HandwritingProfileType.PRESET ||
      profile.status !== HandwritingProfileStatus.ACTIVE ||
      profile.formatVersion !== 1
    ) {
      throw new NotFoundException(
        'Active preset handwriting profile not found',
      );
    }
    const existing = await this.prisma.handwritingAsset.findFirst({
      where: { profileId, status: HandwritingAssetStatus.ACTIVE },
    });
    if (existing !== null) return existing;
    const latest = await this.prisma.handwritingAsset.findFirst({
      where: { profileId },
      orderBy: { version: 'desc' },
    });
    const asset = createPrototypeHandwritingAsset();
    return this.prisma.$transaction(async (transaction) => {
      const created = await transaction.handwritingAsset.create({
        data: {
          profileId,
          version: (latest?.version ?? 0) + 1,
          schemaVersion: asset.schemaVersion,
          data: asset as unknown as Prisma.InputJsonValue,
          sha256: sha256(stableJson(asset)),
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'INSTALL_PROTOTYPE_HANDWRITING_ASSET',
          entityType: 'HandwritingAsset',
          entityId: created.id,
          metadata: { profileId, version: created.version },
        },
      });
      return created;
    });
  }
}
