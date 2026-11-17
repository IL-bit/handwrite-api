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

/** Operator-facing labels of the hardware acceptance checklist (bot). */
export const HARDWARE_VERIFICATION_ITEMS: Record<
  keyof HardwareVerificationChecklist,
  string
> = {
  firmwareAndSettingsCaptured: 'Прошивка и настройки GRBL ($$) сохранены',
  workspaceMeasured: 'Рабочее поле измерено',
  axesAndOriginConfirmed: 'Направления осей (X+ / Y−) и ноль подтверждены',
  homingAndLimitsConfirmed: 'Homing и концевики/soft limits проверены',
  penPositionsMeasured: 'Положения пера (вверх/вниз) измерены',
  feedsMeasured: 'Скорости подач измерены',
  mediaPlacementsMeasured: 'Положения листов и зажимов измерены',
  abortProcedureTested: 'Аварийная остановка проверена',
  acceptanceNcReviewed: 'Тестовый NC проверен на листе',
};

export const COMPLETE_HARDWARE_CHECKLIST: HardwareVerificationChecklist =
  Object.fromEntries(
    Object.keys(HARDWARE_VERIFICATION_ITEMS).map((key) => [key, true]),
  ) as unknown as HardwareVerificationChecklist;

function complete(checklist: HardwareVerificationChecklist): boolean {
  return (
    Object.keys(HARDWARE_VERIFICATION_ITEMS).every(
      (key) => checklist[key as keyof HardwareVerificationChecklist] === true,
    ) && Object.values(checklist).every((value) => value === true)
  );
}

/**
 * Template placeholders must never become VERIFIED: a calibration date in
 * the future is how `docs/operations/plotter-profile.example.json` marks
 * values that still have to be measured.
 */
function placeholderField(
  configuration: PlotterProfileConfiguration,
  now: Date,
): string | null {
  if (Date.parse(configuration.calibration.measuredAt) > now.getTime()) {
    return 'calibration.measuredAt';
  }
  const index = configuration.supportedMediaPlacements.findIndex(
    (placement) => !placement.isVerified,
  );
  return index === -1 ? null : `supportedMediaPlacements[${index}].isVerified`;
}

@Injectable()
export class PlotterProfileService {
  constructor(private readonly prisma: PrismaService) {}

  async list(admin: User) {
    this.assertAdmin(admin);
    return this.prisma.plotterProfile.findMany({
      orderBy: [{ plotterCode: 'asc' }, { version: 'desc' }],
      take: 20,
    });
  }

  async get(admin: User, profileId: string) {
    this.assertAdmin(admin);
    const profile = await this.prisma.plotterProfile.findUnique({
      where: { id: profileId },
    });
    if (profile === null) throw new NotFoundException('Profile not found');
    return {
      profile,
      configuration: parsePlotterProfileConfiguration(profile.configuration),
    };
  }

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
          const created = await transaction.plotterProfile.create({
            data: {
              plotterCode: input.plotterCode,
              version: (latest?.version ?? 0) + 1,
              firmwareName: input.firmwareName.trim(),
              firmwareVersion: input.firmwareVersion.trim(),
              configuration: configuration as unknown as Prisma.InputJsonValue,
              configurationChecksum: checksum,
            },
          });
          await transaction.adminAuditEvent.create({
            data: {
              actorUserId: admin.id,
              action: 'CREATE_PLOTTER_PROFILE',
              entityType: 'PlotterProfile',
              entityId: created.id,
              metadata: {
                plotterCode: created.plotterCode,
                version: created.version,
                checksum,
              },
            },
          });
          return created;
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
        plotterProfileChecksum(configuration) !== profile.configurationChecksum
      ) {
        throw new ConflictException('Plotter profile checksum mismatch');
      }
      const placeholder = placeholderField(configuration, new Date());
      if (placeholder !== null) {
        throw new ConflictException(
          `Profile configuration is not verified: ${placeholder} still holds a template placeholder`,
        );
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
    await this.prisma.$transaction(async (transaction) => {
      const retired = await transaction.plotterProfile.updateMany({
        where: { id: profileId, status: PlotterProfileStatus.VERIFIED },
        data: { status: PlotterProfileStatus.RETIRED },
      });
      if (retired.count !== 1) {
        throw new ConflictException('Verified profile is required');
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'RETIRE_PLOTTER_PROFILE',
          entityType: 'PlotterProfile',
          entityId: profileId,
          metadata: {},
        },
      });
    });
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
