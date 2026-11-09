import { BadRequestException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { normalizeTelegramProfile, UsersService } from './users.service.js';

describe('UsersService', () => {
  it('normalizes and bounds Telegram profile fields', () => {
    const profile = normalizeTelegramProfile({
      telegramId: 9_007_199_254_740_991n,
      username: `  user\u0000${'x'.repeat(40)}  `,
      firstName: '  Иван  ',
      lastName: '',
      languageCode: 'ru',
    });

    expect(profile.telegramId).toBe(9_007_199_254_740_991n);
    expect(profile.username).toHaveLength(32);
    expect(profile.username).not.toContain('\u0000');
    expect(profile.firstName).toBe('Иван');
    expect(profile.lastName).toBeNull();
  });

  it('rejects non-positive Telegram IDs', () => {
    expect(() => normalizeTelegramProfile({ telegramId: 0n })).toThrow(
      BadRequestException,
    );
  });

  it('does not accept a role from profile input', async () => {
    const upsert = jest.fn().mockResolvedValue({ role: UserRole.CLIENT });
    const prisma = { user: { upsert } };
    const config = { get: jest.fn().mockReturnValue('42') };
    const service = new UsersService(prisma as never, config as never);

    await service.upsertTelegramUser({
      telegramId: 41n,
      username: 'client',
    });

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ role: UserRole.CLIENT }),
        update: expect.not.objectContaining({ role: expect.anything() }),
      }),
    );
  });

  it('synchronizes only the configured administrator', async () => {
    const upsert = jest.fn().mockResolvedValue({ role: UserRole.ADMIN });
    const prisma = { user: { upsert } };
    const config = { get: jest.fn().mockReturnValue('9007199254740991') };
    const service = new UsersService(prisma as never, config as never);

    await service.upsertTelegramUser({ telegramId: 9_007_199_254_740_991n });

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ role: UserRole.ADMIN }),
        update: expect.objectContaining({ role: UserRole.ADMIN }),
      }),
    );
  });
});
