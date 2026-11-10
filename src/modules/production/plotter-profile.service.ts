import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  PlotterProfileStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { PlotterProfileConfiguration } from './production.types.js';
import {
  parsePlotterProfileConfiguration,
  plotterProfileChecksum,
} from './plotter-profile.validation.js';

export interface HardwareVerificationChecklist {
  firmwareAndSettingsCaptured: boolean;
  workspaceMeasured: boolean;
  axesAndOriginConfirmed: boolean;
  homingAndLimitsConfirmed: boolean;
  penPositionsMeasured: boolean;
  feedsMeasured: boolean;
  mediaPlacementsMeasured: boolean;
  abortProcedureTested: boolean;
  acceptanceNcReviewed: boolean;
}

function complete(checklist: HardwareVerificationChecklist): boolean {
  return Object.values(checklist).every((value) => value === true);
}

@Injectable()
export class PlotterProfileService {
  constructor(private readonly prisma: PrismaService) {}

  async createDraft(
    admin: User,
    input: {
      plotterCode: string;
      firmwareName: string;
      firmwareVersion: string;
      configuration: PlotterProfileConfiguration;
    },
  ) {
    this.assertAdmin(admin);
    if (!/^[A-Z0-9_-]{1,64}$/.test(input.plotterCode)) {
      throw new ConflictException('Invalid plotter code');
    }
    if (
      input.firmwareName.trim().length === 0 ||
      input.firmwareName.length > 64 ||
      input.firmwareVersion.trim().length === 0 ||
      input.firmwareVersion.length > 64
    ) {
      throw new ConflictException('Invalid firmware identity');
    }
    const configuration = parsePlotterProfileConfiguration(input.configuration);
    const checksum = plotterProfileChecksum(configuration);
    const existing = await this.prisma.plotterProfile.findUnique({
      where: {
        plotterCode_firmwareName_firmwareVersion_configurationChecksum: {
          plotterCode: input.plotterCode,
          firmwareName: input.firmwareName.trim(),
          firmwareVersion: input.firmwareVersion.trim(),
          configurationChecksum: checksum,
        },
      },
    });
    if (existing !== null) return existing;
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const latest = await transaction.plotterProfile.findFirst({
            where: { plotterCode: input.plotterCode },
            orderBy: { version: 'desc' },
            select: { version: true },
          });
          return transaction.plotterProfile.create({
            data: {
              plotterCode: input.plotterCode,
              version: (latest?.version ?? 0) + 1,
              firmwareName: input.firmwareName.trim(),
              firmwareVersion: input.firmwareVersion.trim(),
              configuration: configuration as unknown as Prisma.InputJsonValue,
              configurationChecksum: checksum,
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error.code === 'P2002' || error.code === 'P2034')
      ) {
        const concurrent = await this.prisma.plotterProfile.findFirst({
          where: {
            plotterCode: input.plotterCode,
            firmwareName: input.firmwareName.trim(),
            firmwareVersion: input.firmwareVersion.trim(),
            configurationChecksum: checksum,
          },
        });
        if (concurrent !== null) return concurrent;
        throw new ConflictException('Plotter profile version was changed');
      }
      throw error;
    }
  }

  async verify(
    admin: User,
    profileId: string,
    checklist: HardwareVerificationChecklist,
  ) {
    this.assertAdmin(admin);
    if (!complete(checklist)) {
      throw new ConflictException('Hardware acceptance checklist is required');
    }
    return this.prisma.$transaction(async (transaction) => {
      const profile = await transaction.plotterProfile.findUnique({
        where: { id: profileId },
      });
      if (profile === null) throw new NotFoundException('Profile not found');
      if (profile.status === PlotterProfileStatus.VERIFIED) return profile;
      if (profile.status !== PlotterProfileStatus.DRAFT) {
        throw new ConflictException('Profile cannot be verified');
      }
      const active = await transaction.plotterProfile.findFirst({
        where: {
          plotterCode: profile.plotterCode,
          status: PlotterProfileStatus.VERIFIED,
          id: { not: profile.id },
        },
        select: { id: true },
      });
      if (active !== null) {
        throw new ConflictException(
          'Retire the active plotter profile before verification',
        );
      }
      const configuration = parsePlotterProfileConfiguration(
        profile.configuration,
      );
      if (
        plotterProfileChecksum(configuration) !==
          profile.configurationChecksum ||
        configuration.supportedMediaPlacements.some(
          (placement) => !placement.isVerified,
        )
      ) {
        throw new ConflictException('Profile configuration is not verified');
      }
      const verifiedAt = new Date();
      const updated = await transaction.plotterProfile.update({
        where: { id: profile.id },
        data: {
          status: PlotterProfileStatus.VERIFIED,
          verifiedByUserId: admin.id,
          verifiedAt,
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'VERIFY_PLOTTER_PROFILE',
          entityType: 'PlotterProfile',
          entityId: profile.id,
          metadata: {
            version: profile.version,
            checksum: profile.configurationChecksum,
            checklist,
          } as unknown as Prisma.InputJsonValue,
        },
      });
      return updated;
    });
  }

  async retire(admin: User, profileId: string) {
    this.assertAdmin(admin);
    const retired = await this.prisma.plotterProfile.updateMany({
      where: { id: profileId, status: PlotterProfileStatus.VERIFIED },
      data: { status: PlotterProfileStatus.RETIRED },
    });
    if (retired.count !== 1) {
      throw new ConflictException('Verified profile is required');
    }
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
