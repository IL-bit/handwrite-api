import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { User } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import type {
  NormalizedTelegramProfile,
  TelegramProfileInput,
} from './users.types.js';

const PROFILE_LIMITS = {
  username: 32,
  firstName: 64,
  lastName: 64,
  languageCode: 35,
} as const;

function normalizeOptionalProfileValue(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = [...value]
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint > 31 && codePoint !== 127;
    })
    .join('')
    .trim();

  if (normalized.length === 0) {
    return null;
  }

  return [...normalized].slice(0, maxLength).join('');
}

export function normalizeTelegramProfile(
  profile: TelegramProfileInput,
): NormalizedTelegramProfile {
  if (profile.telegramId <= 0n) {
    throw new BadRequestException('Invalid Telegram user');
  }

  return {
    telegramId: profile.telegramId,
    username: normalizeOptionalProfileValue(
      profile.username,
      PROFILE_LIMITS.username,
    ),
    firstName: normalizeOptionalProfileValue(
      profile.firstName,
      PROFILE_LIMITS.firstName,
    ),
    lastName: normalizeOptionalProfileValue(
      profile.lastName,
      PROFILE_LIMITS.lastName,
    ),
    languageCode: normalizeOptionalProfileValue(
      profile.languageCode,
      PROFILE_LIMITS.languageCode,
    ),
  };
}

@Injectable()
export class UsersService {
  private readonly adminId?: bigint;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    const configuredAdminId = config.get('TELEGRAM_ADMIN_ID', { infer: true });
    this.adminId =
      configuredAdminId === undefined ? undefined : BigInt(configuredAdminId);
  }

  async upsertTelegramUser(profile: TelegramProfileInput): Promise<User> {
    const normalized = normalizeTelegramProfile(profile);
    const isConfiguredAdmin = normalized.telegramId === this.adminId;
    const profileData = {
      username: normalized.username,
      firstName: normalized.firstName,
      lastName: normalized.lastName,
      languageCode: normalized.languageCode,
      lastSeenAt: new Date(),
    };

    return this.prisma.user.upsert({
      where: { telegramId: normalized.telegramId },
      create: {
        telegramId: normalized.telegramId,
        ...profileData,
        role: isConfiguredAdmin ? UserRole.ADMIN : UserRole.CLIENT,
      },
      update: {
        ...profileData,
        ...(isConfiguredAdmin ? { role: UserRole.ADMIN } : {}),
      },
    });
  }

  findByTelegramId(telegramId: bigint): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { telegramId } });
  }
}
