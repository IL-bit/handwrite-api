import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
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
import {
  loadSystemHandwritingAsset,
  type SystemHandwritingCode,
} from './handwriting/system-handwriting-assets.js';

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
    await this.ensureSystemResources().catch(() => undefined);
  }

  async ensureSystemResources(): Promise<void> {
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
        update: {
          ownerId: null,
          type: HandwritingProfileType.PRESET,
          name: systemProfile.name,
          status: HandwritingProfileStatus.ACTIVE,
          formatVersion: 1,
        },
      });
      await this.ensureSystemAsset(profile.id, systemProfile.code);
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
      profile.systemCode !== null ||
      profile.status === HandwritingProfileStatus.INACTIVE ||
      profile.formatVersion !== 1
    ) {
      throw new NotFoundException(
        'Active preset handwriting profile not found',
      );
    }
    return this.ensureActivePrototypeAsset(profileId, admin);
  }

  async repairSystemAsset(admin: User, code: 'INTER' | 'MONTSERRAT') {
    if (admin.role !== UserRole.ADMIN || admin.isBlocked) {
      throw new ForbiddenException('Admin access required');
    }
    const expected = SYSTEM_HANDWRITING_PROFILES.find(
      (profile) => profile.code === code,
    );
    if (expected === undefined)
      throw new NotFoundException('System profile not found');
    const profile = await this.prisma.handwritingProfile.upsert({
      where: { systemCode: code },
      create: {
        type: HandwritingProfileType.PRESET,
        systemCode: code,
        name: expected.name,
        status: HandwritingProfileStatus.ACTIVE,
        formatVersion: 1,
      },
      update: {
        ownerId: null,
        type: HandwritingProfileType.PRESET,
        status: HandwritingProfileStatus.ACTIVE,
        formatVersion: 1,
      },
    });
    return this.ensureSystemAsset(profile.id, code);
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

  private async ensureSystemAsset(
    profileId: string,
    code: SystemHandwritingCode,
  ) {
    const expected = loadSystemHandwritingAsset(code);
    const current = await this.prisma.handwritingAsset.findFirst({
      where: { profileId, status: HandwritingAssetStatus.ACTIVE },
    });
    if (current?.sha256 === expected.checksum) return current;
    return this.prisma.$transaction(
      async (transaction) => {
        await transaction.$executeRaw`SELECT pg_advisory_xact_lock(1213482827)`;
        const existing = await transaction.handwritingAsset.findFirst({
          where: { profileId, status: HandwritingAssetStatus.ACTIVE },
        });
        if (existing?.sha256 === expected.checksum) return existing;
        const latest = await transaction.handwritingAsset.findFirst({
          where: { profileId },
          orderBy: { version: 'desc' },
        });
        await transaction.handwritingAsset.updateMany({
          where: { profileId, status: HandwritingAssetStatus.ACTIVE },
          data: { status: HandwritingAssetStatus.RETIRED },
        });
        return transaction.handwritingAsset.create({
          data: {
            profileId,
            version: (latest?.version ?? 0) + 1,
            schemaVersion: expected.asset.schemaVersion,
            data: expected.asset as unknown as Prisma.InputJsonValue,
            sha256: expected.checksum,
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }
}
