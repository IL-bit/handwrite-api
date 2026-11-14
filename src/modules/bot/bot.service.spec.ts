import { BadRequestException } from '@nestjs/common';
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

function staleCallbackUpdate(updateId: number, data: string) {
  const update = callbackUpdate(updateId, data);
  return {
    ...update,
    callback_query: {
      ...update.callback_query,
      message: {
        message_id: 10,
        chat: { id: TELEGRAM_ID, type: 'private' },
      },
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
    expect(JSON.stringify(response?.keyboard)).toContain('menu:handwritings');
    expect(JSON.stringify(response?.keyboard)).toContain('menu:faq');
    expect(JSON.stringify(response?.keyboard)).toContain('menu:support');
  });

  it('shows concise FAQ without exposing unsupported actions', async () => {
    const { service } = createService(UserRole.CLIENT);

    const response = await service.process(
      callbackUpdate(9, BOT_CALLBACKS.FAQ),
    );

    expect(response?.text).toContain('Частые вопросы');
    expect(response?.text).toContain('DOCX');
    expect(JSON.stringify(response?.keyboard)).toContain(BOT_CALLBACKS.SUPPORT);
  });

  it('recovers stale navigation by opening a fresh requested screen', async () => {
    const processedTelegramUpdate = {
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const service = new BotService(
      {
        processedTelegramUpdate,
        botSession: {
          findFirst: jest
            .fn()
            .mockResolvedValue({ screenMessageId: 99, state: 'IDLE' }),
          upsert: jest.fn().mockResolvedValue({}),
        },
      } as never,
      {
        upsertTelegramUser: jest.fn().mockResolvedValue({
          id: 'user-id',
          telegramId: BigInt(TELEGRAM_ID),
          role: UserRole.CLIENT,
          isBlocked: false,
        }),
      } as never,
      { canActivate: jest.fn().mockResolvedValue(false) } as never,
      { warn: jest.fn(), info: jest.fn() } as never,
    );

    const response = await service.process(
      staleCallbackUpdate(15, BOT_CALLBACKS.FAQ),
    );

    expect(response?.text).toContain('Частые вопросы');
    expect(response?.text).not.toContain('Этот экран устарел');
    expect(response).toMatchObject({
      presentation: 'new-screen',
      deactivateSource: true,
    });
  });

  it('does not execute a mutation from a stale screen', async () => {
    const orders = {
      configure: jest.fn(),
      createOrGetDraft: jest.fn().mockResolvedValue({ id: 'order-id' }),
      getSummary: jest.fn().mockResolvedValue({
        status: 'CREATED',
        tariffVersionId: null,
      }),
    };
    const service = new BotService(
      {
        processedTelegramUpdate: {
          create: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        botSession: {
          findFirst: jest
            .fn()
            .mockResolvedValue({ screenMessageId: 99, state: 'IDLE' }),
          upsert: jest.fn().mockResolvedValue({}),
        },
      } as never,
      {
        upsertTelegramUser: jest.fn().mockResolvedValue({
          id: 'user-id',
          telegramId: BigInt(TELEGRAM_ID),
          role: UserRole.CLIENT,
          isBlocked: false,
        }),
      } as never,
      { canActivate: jest.fn().mockResolvedValue(false) } as never,
      { warn: jest.fn(), info: jest.fn() } as never,
      orders as never,
    );

    const response = await service.process(
      staleCallbackUpdate(16, BOT_CALLBACKS.ORDER_QUOTE_CONFIRM),
    );

    expect(orders.configure).not.toHaveBeenCalled();
    expect(response?.text).toContain('нет опубликованных тарифов');
    expect(response?.text).not.toContain('Этот экран устарел');
  });

  it('does not start an order when no published tariff is available', async () => {
    const prisma = {
      processedTelegramUpdate: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      botSession: {
        findFirst: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };
    const user = {
      id: 'client-user',
      telegramId: BigInt(TELEGRAM_ID),
      role: UserRole.CLIENT,
      isBlocked: false,
    };
    const orders = {
      createOrGetDraft: jest.fn().mockResolvedValue({ id: 'order-id' }),
      getSummary: jest.fn().mockResolvedValue({
        status: 'CREATED',
        tariffVersionId: null,
      }),
    };
    const catalogQuery = {
      listPublishedTariffs: jest.fn().mockResolvedValue([]),
    };
    const service = new BotService(
      prisma as never,
      { upsertTelegramUser: jest.fn().mockResolvedValue(user) } as never,
      { canActivate: jest.fn().mockResolvedValue(false) } as never,
      { warn: jest.fn() } as never,
      orders as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      catalogQuery as never,
    );

    const response = await service.process(
      callbackUpdate(10, BOT_CALLBACKS.NEW_ORDER),
    );

    expect(response?.text).toContain('нет опубликованных тарифов');
    expect(response?.text).not.toContain('оплат');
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

  it('protects dynamic payment review callbacks with the admin guard', async () => {
    const { service, adminGuard } = createService(UserRole.CLIENT, false);

    const response = await service.process(
      callbackUpdate(11, 'admin:pay:view:attempt-id'),
    );

    expect(response?.callbackAnswer).toBe(BOT_MESSAGES.ADMIN_DENIED);
    expect(adminGuard.canActivate).toHaveBeenCalledWith(BigInt(TELEGRAM_ID));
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

  it('uses Tariff.id for activation and exposes separate copy buttons', async () => {
    const processedTelegramUpdate = {
      create: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const prisma = {
      processedTelegramUpdate,
      botSession: { findFirst: jest.fn().mockResolvedValue(null) },
      pricingConfigurationVersion: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const user = {
      id: 'admin-user',
      telegramId: BigInt(TELEGRAM_ID),
      role: UserRole.ADMIN,
      isBlocked: false,
    };
    const catalogAdmin = {
      setTariffActive: jest.fn().mockResolvedValue({}),
    };
    const catalogQuery = {
      getAdminTariff: jest.fn().mockResolvedValue({
        id: 'tariff-id',
        code: 'BASIC',
        isActive: true,
        versions: [
          {
            id: 'tariff-version-id',
            version: 1,
            displayName: 'Базовый <тариф>',
            pricePerPageKgs: '10.00',
            validFrom: new Date('2026-11-13T03:00:00.000Z'),
            validTo: null,
          },
        ],
      }),
    };
    const service = new BotService(
      prisma as never,
      { upsertTelegramUser: jest.fn().mockResolvedValue(user) } as never,
      { canActivate: jest.fn().mockResolvedValue(true) } as never,
      { warn: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      catalogAdmin as never,
      catalogQuery as never,
    );

    const response = await service.process(
      callbackUpdate(7, 'admin:tariff:on:tariff-id'),
    );

    expect(catalogAdmin.setTariffActive).toHaveBeenCalledWith(
      user,
      'tariff-id',
      true,
    );
    expect(response?.text).toContain('ID тарифа: <code>tariff-id</code>');
    expect(response?.text).toContain(
      'ID версии: <code>tariff-version-id</code>',
    );
    expect(JSON.stringify(response?.keyboard)).toContain(
      '"copy_text":{"text":"tariff-id"}',
    );
    expect(JSON.stringify(response?.keyboard)).toContain(
      '"copy_text":{"text":"tariff-version-id"}',
    );
    expect(response?.text).toContain('Базовый &lt;тариф&gt;');
  });

  it('adds TariffVersion.id to pricing without asking for its price', async () => {
    const prisma = {
      processedTelegramUpdate: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      botSession: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const user = {
      id: 'admin-user',
      telegramId: BigInt(TELEGRAM_ID),
      role: UserRole.ADMIN,
      isBlocked: false,
    };
    const pricing = {
      createDraft: jest.fn().mockResolvedValue({
        id: 'draft-id',
        version: 2,
        rules: {
          schemaVersion: 1,
          tariffPricesByVersion: { 'tariff-version-id': '10' },
        },
      }),
      addTariffVersion: jest.fn().mockResolvedValue({}),
    };
    const service = new BotService(
      prisma as never,
      { upsertTelegramUser: jest.fn().mockResolvedValue(user) } as never,
      { canActivate: jest.fn().mockResolvedValue(true) } as never,
      { warn: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      pricing as never,
    );

    await service.process(
      callbackUpdate(8, 'admin:pricing:add:tariff-version-id'),
    );

    expect(pricing.addTariffVersion).toHaveBeenCalledWith(
      user,
      'draft-id',
      'tariff-version-id',
    );
  });

  it('opens every implemented catalog section without placeholder labels', async () => {
    const { service } = createService(UserRole.ADMIN, true);

    const response = await service.process(
      callbackUpdate(12, BOT_CALLBACKS.ADMIN_CATALOG),
    );
    const keyboard = JSON.stringify(response?.keyboard);

    expect(keyboard).toContain('admin:catalog:tools');
    expect(keyboard).toContain('admin:catalog:media');
    expect(keyboard).toContain('admin:catalog:handwriting');
    expect(keyboard).not.toContain('скоро');
  });

  it('shows the missing pricing field and a recovery action to an admin', async () => {
    const prisma = {
      processedTelegramUpdate: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      botSession: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const user = {
      id: 'admin-user',
      telegramId: BigInt(TELEGRAM_ID),
      role: UserRole.ADMIN,
      isBlocked: false,
    };
    const pricing = {
      createDraft: jest.fn().mockResolvedValue({ id: 'draft-id' }),
      preview: jest.fn().mockResolvedValue({
        version: 1,
        checksum: 'checksum',
        changed: true,
        changedSections: [],
      }),
      validateDraft: jest
        .fn()
        .mockRejectedValue(
          new BadRequestException('quoteValidityMinutes is invalid'),
        ),
    };
    const service = new BotService(
      prisma as never,
      { upsertTelegramUser: jest.fn().mockResolvedValue(user) } as never,
      { canActivate: jest.fn().mockResolvedValue(true) } as never,
      { warn: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      pricing as never,
    );

    const response = await service.process(
      callbackUpdate(13, BOT_CALLBACKS.ADMIN_PRICING_PREVIEW),
    );

    expect(response?.text).toContain('Не настроен срок действия расчёта');
    expect(JSON.stringify(response?.keyboard)).toContain(
      BOT_CALLBACKS.ADMIN_PRICING_DRAFT,
    );
  });

  it('opens quote validity input with explicit callback feedback', async () => {
    const prisma = {
      processedTelegramUpdate: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      botSession: {
        findFirst: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };
    const user = {
      id: 'admin-user',
      telegramId: BigInt(TELEGRAM_ID),
      role: UserRole.ADMIN,
      isBlocked: false,
    };
    const pricing = {
      createDraft: jest.fn().mockResolvedValue({ id: 'draft-id' }),
    };
    const service = new BotService(
      prisma as never,
      { upsertTelegramUser: jest.fn().mockResolvedValue(user) } as never,
      { canActivate: jest.fn().mockResolvedValue(true) } as never,
      { warn: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      pricing as never,
    );

    const response = await service.process(
      callbackUpdate(14, BOT_CALLBACKS.ADMIN_PRICING_VALIDITY),
    );

    expect(response?.text).toContain('Введите целое количество минут');
    expect(response?.callbackAnswer).toBe('Теперь отправьте количество минут');
    expect(prisma.botSession.upsert).toHaveBeenCalled();
  });
});
