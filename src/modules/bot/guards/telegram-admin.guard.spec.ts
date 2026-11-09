import { UserRole } from '../../../generated/prisma/enums.js';
import { jest } from '@jest/globals';
import { TelegramAdminGuard } from './telegram-admin.guard.js';

describe('TelegramAdminGuard', () => {
  const createGuard = (user: unknown, adminId = '42') => {
    const users = { findByTelegramId: jest.fn().mockResolvedValue(user) };
    const config = { get: jest.fn().mockReturnValue(adminId) };
    return {
      guard: new TelegramAdminGuard(users as never, config as never),
      users,
    };
  };

  it('allows only the configured, active administrator', async () => {
    const { guard } = createGuard({ role: UserRole.ADMIN, isBlocked: false });

    await expect(guard.canActivate(42n)).resolves.toBe(true);
  });

  it('rejects a role without the configured Telegram ID', async () => {
    const { guard, users } = createGuard({
      role: UserRole.ADMIN,
      isBlocked: false,
    });

    await expect(guard.canActivate(41n)).resolves.toBe(false);
    expect(users.findByTelegramId).not.toHaveBeenCalled();
  });

  it('rejects clients and blocked administrators', async () => {
    const client = createGuard({ role: UserRole.CLIENT, isBlocked: false });
    const blocked = createGuard({ role: UserRole.ADMIN, isBlocked: true });

    await expect(client.guard.canActivate(42n)).resolves.toBe(false);
    await expect(blocked.guard.canActivate(42n)).resolves.toBe(false);
  });
});
