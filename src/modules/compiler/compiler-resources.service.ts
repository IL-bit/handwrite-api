import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { Prisma, User } from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { SYSTEM_HANDWRITING_PROFILES } from '../catalog/system-handwriting.js';
import { sha256, stableJson } from './compiler-configuration.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}

@Injectable()
export class CompilerResourcesService implements OnApplicationBootstrap {
  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    for (const systemProfile of SYSTEM_HANDWRITING_PROFILES) {
      const profile = await this.prisma.handwritingProfile.upsert({
        where: { systemCode: systemProfile.code },
        create: {
          type: HandwritingProfileType.PRESET,
          systemCode: systemProfile.code,
          name: systemProfile.name,
          status: HandwritingProfileStatus.ACTIVE,
          formatVersion: 1,
        },
        update: {},
      });
      await this.ensureActivePrototypeAsset(profile.id);
    }
  }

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
    return this.ensureActivePrototypeAsset(profileId, admin);
  }

  private async ensureActivePrototypeAsset(profileId: string, admin?: User) {
    const existing = await this.prisma.handwritingAsset.findFirst({
      where: { profileId, status: HandwritingAssetStatus.ACTIVE },
    });
    if (existing !== null) return existing;
    const latest = await this.prisma.handwritingAsset.findFirst({
      where: { profileId },
      orderBy: { version: 'desc' },
    });
    const asset = createPrototypeHandwritingAsset();
    try {
      return await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.handwritingAsset.create({
          data: {
            profileId,
            version: (latest?.version ?? 0) + 1,
            schemaVersion: asset.schemaVersion,
            data: asset as unknown as Prisma.InputJsonValue,
            sha256: sha256(stableJson(asset)),
          },
        });
        if (admin !== undefined) {
          await transaction.adminAuditEvent.create({
            data: {
              actorUserId: admin.id,
              action: 'INSTALL_PROTOTYPE_HANDWRITING_ASSET',
              entityType: 'HandwritingAsset',
              entityId: created.id,
              metadata: { profileId, version: created.version },
            },
          });
        }
        return created;
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const concurrent = await this.prisma.handwritingAsset.findFirst({
        where: { profileId, status: HandwritingAssetStatus.ACTIVE },
      });
      if (concurrent === null) throw error;
      return concurrent;
    }
  }
}
