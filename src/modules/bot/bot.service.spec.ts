import { UserRole } from '../../generated/prisma/enums.js';
import { jest } from '@jest/globals';
import { BOT_CALLBACKS, BOT_MESSAGES } from './bot.constants.js';
import { BotService } from './bot.service.js';

const TELEGRAM_ID = 9_007_199_254_740_991;

function messageUpdate(updateId: number, text: string) {
  return {
    update_id: updateId,
    message: {
      message_id: 1,
      from: {
        id: TELEGRAM_ID,
        is_bot: false,
        first_name: 'Иван',
        username: 'client',
        language_code: 'ru',
      },
      chat: { id: TELEGRAM_ID, type: 'private' },
      date: 1,
      text,
    },
  };
}

function callbackUpdate(updateId: number, data: string) {
  return {
    update_id: updateId,
    callback_query: {
      id: `callback-${updateId}`,
      from: {
        id: TELEGRAM_ID,
        is_bot: false,
        first_name: 'Иван',
      },
      chat_instance: 'test',
      data,
    },
  };
}

function createService(role: UserRole, adminAllowed = false) {
  const processedTelegramUpdate = {
    create: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const prisma = { processedTelegramUpdate };
  const users = {
    upsertTelegramUser: jest.fn().mockResolvedValue({
      id: 'user-id',
      telegramId: BigInt(TELEGRAM_ID),
      role,
      isBlocked: false,
    }),
  };
  const adminGuard = {
    canActivate: jest.fn().mockResolvedValue(adminAllowed),
  };
  const logger = { warn: jest.fn() };
  const service = new BotService(
    prisma as never,
    users as never,
    adminGuard as never,
    logger as never,
  );

  return { service, prisma, users, adminGuard };
}

describe('BotService', () => {
  it('builds the client menu and converts Telegram ID to bigint', async () => {
    const { service, users } = createService(UserRole.CLIENT);

    const response = await service.process(messageUpdate(1, '/start'));

    expect(response?.text).toBe(BOT_MESSAGES.START);
    expect(JSON.stringify(response?.keyboard)).not.toContain('admin:open');
    expect(users.upsertTelegramUser).toHaveBeenCalledWith(
      expect.objectContaining({ telegramId: BigInt(TELEGRAM_ID) }),
    );
  });

  it('adds the admin entry point only for a server-side admin role', async () => {
    const { service } = createService(UserRole.ADMIN);

    const response = await service.process(messageUpdate(2, '/start'));

    expect(JSON.stringify(response?.keyboard)).toContain(
      BOT_CALLBACKS.ADMIN_OPEN,
    );
  });

  it('checks the admin guard for every admin callback', async () => {
    const denied = createService(UserRole.CLIENT, false);
    const allowed = createService(UserRole.ADMIN, true);

    const deniedResponse = await denied.service.process(
      callbackUpdate(3, BOT_CALLBACKS.ADMIN_OPEN),
    );
    const allowedResponse = await allowed.service.process(
      callbackUpdate(4, BOT_CALLBACKS.ADMIN_OPEN),
    );

    expect(deniedResponse).toEqual(
      expect.objectContaining({ callbackAnswer: BOT_MESSAGES.ADMIN_DENIED }),
    );
    expect(allowedResponse?.text).toBe(BOT_MESSAGES.ADMIN);
    expect(denied.adminGuard.canActivate).toHaveBeenCalledTimes(1);
    expect(allowed.adminGuard.canActivate).toHaveBeenCalledTimes(1);
  });

  it('rejects unknown or modified callbacks without invoking admin logic', async () => {
    const { service, adminGuard } = createService(UserRole.ADMIN, true);

    const response = await service.process(
      callbackUpdate(5, `${BOT_CALLBACKS.ADMIN_OPEN}:modified`),
    );

    expect(response).toEqual(
      expect.objectContaining({ callbackAnswer: BOT_MESSAGES.UNKNOWN }),
    );
    expect(response?.text).toBeUndefined();
    expect(adminGuard.canActivate).not.toHaveBeenCalled();
  });

  it('keeps cancel idempotent and suppresses a repeated update', async () => {
    const { service, prisma } = createService(UserRole.CLIENT);
    prisma.processedTelegramUpdate.create
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce({ code: 'P2002' });
    prisma.processedTelegramUpdate.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const first = await service.process(messageUpdate(6, '/cancel'));
    const duplicate = await service.process(messageUpdate(6, '/cancel'));

    expect(first?.text).toBe(BOT_MESSAGES.CANCEL);
    expect(duplicate).toBeNull();
  });
});
