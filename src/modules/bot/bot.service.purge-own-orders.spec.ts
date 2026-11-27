import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { BotService, type BotResponse } from './bot.service.js';
import { BOT_CALLBACKS } from './bot.constants.js';
import { createAdminMenu } from './keyboards/admin-menu.keyboard.js';

const ADMIN_TG = 900_000_003;
let sequence = 80_000;

function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

function callback(data: string) {
  sequence += 1;
  return {
    update_id: sequence,
    callback_query: {
      id: `cb-${sequence}`,
      from: { id: ADMIN_TG, is_bot: false, first_name: 'A' },
      chat_instance: 'x',
      data,
      message: { message_id: 10, chat: { id: ADMIN_TG, type: 'private' } },
    },
  };
}

function harness(isAdmin: boolean) {
  const prisma = {
    processedTelegramUpdate: {
      create: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    botSession: {
      findFirst: asyncFn(() => null),
      findUnique: asyncFn(() => null),
      upsert: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
      deleteMany: asyncFn(() => ({ count: 1 })),
    },
  };
  const users = {
    upsertTelegramUser: asyncFn(() => ({
      id: 'admin-user',
      telegramId: BigInt(ADMIN_TG),
      role: isAdmin ? UserRole.ADMIN : UserRole.CLIENT,
      isBlocked: false,
    })),
  };
  const adminGuard = { canActivate: asyncFn(() => isAdmin) };
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
  const purge = {
    countOwn: asyncFn(() => 4),
    purgeOwn: asyncFn(() => ({ orders: 4, storageObjects: 7 })),
  };
  const positional: unknown[] = [prisma, users, adminGuard, logger];
  while (positional.length < 34) positional.push(undefined);
  positional.push(purge);
  const service = new (
    BotService as unknown as new (...args: unknown[]) => BotService
  )(...positional);
  return {
    purge,
    prisma,
    run: async (update: unknown) =>
      (await service.process(update)) as BotResponse,
  };
}

describe('admin «🧹 Удалить мои заказы»', () => {
  it('is in the admin menu', () => {
    expect(JSON.stringify(createAdminMenu())).toContain(
      BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS,
    );
  });

  it('asks to confirm and shows how many orders will go', async () => {
    const h = harness(true);

    const screen = await h.run(callback(BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS));

    expect(screen.text).toContain('Будет удалено ваших заказов: <b>4</b>');
    expect(screen.text).toContain('необратимо');
    expect(JSON.stringify(screen.keyboard)).toContain(
      BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS_CONFIRM,
    );
    expect(h.purge.purgeOwn).not.toHaveBeenCalled();
  });

  it('deletes after confirmation and reports the count', async () => {
    const h = harness(true);

    const screen = await h.run(
      callback(BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS_CONFIRM),
    );

    expect(h.purge.purgeOwn).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'admin-user' }),
    );
    expect(screen.text).toContain('Удалено ваших заказов: <b>4</b>');
    expect(JSON.stringify(screen.keyboard)).toContain(
      BOT_CALLBACKS.MY_HANDWRITINGS,
    );
  });

  it('refuses a non-administrator without touching orders', async () => {
    const h = harness(false);

    for (const data of [
      BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS,
      BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS_CONFIRM,
    ]) {
      const response = await h.run(callback(data));
      expect(JSON.stringify(response)).toContain('Недостаточно прав');
    }
    expect(h.purge.countOwn).not.toHaveBeenCalled();
    expect(h.purge.purgeOwn).not.toHaveBeenCalled();
  });
});
