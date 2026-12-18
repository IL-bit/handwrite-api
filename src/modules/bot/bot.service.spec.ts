import { BadRequestException } from '@nestjs/common';
import { UserRole } from '../../generated/prisma/enums.js';
import { jest } from '@jest/globals';
import { BOT_CALLBACKS, BOT_MESSAGES } from './bot.constants.js';
import { BotService } from './bot.service.js';
import { CATALOG_BOOTSTRAP_MANIFEST } from '../catalog/catalog-bootstrap.manifest.js';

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

  it('sends the Word guide as its own message from help and from old screens', async () => {
    const { service } = createService(UserRole.CLIENT);

    const help = await service.process(callbackUpdate(10, BOT_CALLBACKS.HELP));
    expect(JSON.stringify(help?.keyboard)).toContain(BOT_CALLBACKS.WORD_GUIDE);

    for (const update of [
      callbackUpdate(11, BOT_CALLBACKS.WORD_GUIDE),
      staleCallbackUpdate(12, BOT_CALLBACKS.WORD_GUIDE),
    ]) {
      const response = await service.process(update);
      expect(response?.text).toBe(BOT_MESSAGES.WORD_GUIDE);
      expect(response?.parseMode).toBe('HTML');
      // not a screen: the upload screen the client is on stays
      expect(response?.presentation).toBeUndefined();
    }
    expect(BOT_MESSAGES.WORD_GUIDE.length).toBeLessThan(4096);
    expect(BOT_MESSAGES.WORD_GUIDE).toContain('PNG или JPEG');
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
      findActiveDraft: jest.fn().mockResolvedValue(null),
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

  it('states the drawing allowance once and in the correct case', async () => {
    const tariff = (
      displayName: string,
      description: string,
      includedDrawingCount: number,
    ) => ({
      id: displayName,
      displayName,
      description,
      pricePerPageKgs: '20',
      includedDrawingCount,
      drawingPricePerExtraKgs: '7',
    });
    const { service } = createService(UserRole.CLIENT);
    (service as unknown as { catalogQuery: unknown }).catalogQuery = {
      listPublishedTariffs: jest
        .fn()
        .mockResolvedValue([
          ...CATALOG_BOOTSTRAP_MANIFEST.tariffs.map((item) =>
            tariff(
              item.displayName,
              item.description,
              item.includedDrawingCount,
            ),
          ),
          tariff('Свой', 'Описание владельца.', 5),
        ]),
    };

    const response = await service.process(
      callbackUpdate(40, BOT_CALLBACKS.PRICING),
    );
    const text = response?.text ?? '';

    expect(text.match(/Включены первые 3 графических объекта/gu)).toHaveLength(
      1,
    );
    expect(text.match(/Включены первые 5 графических объектов/gu)).toHaveLength(
      2,
    );
    expect(text).toContain(
      'Включены первые 5 графических объектов любого типа.',
    );
    expect(text).not.toMatch(/5 графических объекта/u);
  });

  it('advertises the current lowest page price in the greeting', () => {
    const lowest = Math.min(
      ...CATALOG_BOOTSTRAP_MANIFEST.tariffs.map(({ pricePerPageKgs }) =>
        Number(pricePerPageKgs),
      ),
    );
    expect(BOT_MESSAGES.START).toContain(`От ${lowest} сом за страницу`);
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

  describe('catalog release and draft-aware creation', () => {
    const admin = {
      id: 'admin-user',
      telegramId: BigInt(TELEGRAM_ID),
      role: UserRole.ADMIN,
      isBlocked: false,
    };
    const mediaFlow = {
      step: 'catalogMediaPreview',
      code: 'A3_SHEETS',
      displayName: 'Листы A3',
      kind: 'SEPARATE_SHEETS',
      requiresMeeting: false,
      priceKgs: '0',
      operationId: 'op-a3',
    };

    function adminService(options: {
      session?: Record<string, unknown> | null;
      draft?: Record<string, unknown> | null;
      published?: Record<string, unknown> | null;
      catalogReadiness?: Record<string, unknown>;
      catalogBootstrap?: Record<string, unknown>;
      catalogPricingAdmin?: Record<string, unknown>;
    }) {
      const pricingFind = jest.fn(({ where }: { where: { status: string } }) =>
        Promise.resolve(
          where.status === 'DRAFT'
            ? (options.draft ?? null)
            : (options.published ?? null),
        ),
      );
      const prisma = {
        processedTelegramUpdate: {
          create: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        botSession: {
          findFirst: jest.fn().mockResolvedValue(options.session ?? null),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          upsert: jest.fn().mockResolvedValue({}),
        },
        pricingConfigurationVersion: { findFirst: pricingFind },
      };
      const args: unknown[] = new Array(29).fill(undefined);
      args[0] = prisma;
      args[1] = { upsertTelegramUser: jest.fn().mockResolvedValue(admin) };
      args[2] = { canActivate: jest.fn().mockResolvedValue(true) };
      args[3] = { warn: jest.fn(), info: jest.fn() };
      args[26] = options.catalogReadiness;
      args[27] = options.catalogBootstrap;
      args[28] = options.catalogPricingAdmin;
      const service = new (
        BotService as unknown as new (...values: unknown[]) => BotService
      )(...args);
      return { service, prisma };
    }

    it('offers continue / add-to-draft / cancel instead of publishing a foreign draft', async () => {
      const createMedia = jest.fn();
      const { service } = adminService({
        session: { state: 'ADMIN_PRICING_INPUT', flowData: mediaFlow },
        draft: {
          version: 5,
          rules: { mediaPrices: { other: '30' }, schemaVersion: 3 },
        },
        published: { rules: { mediaPrices: {}, schemaVersion: 3 } },
        catalogPricingAdmin: { createMedia },
      });

      const response = await service.process(
        callbackUpdate(40, 'admin:catalog:create:confirm:media'),
      );

      expect(response?.text).toContain('Уже есть неопубликованный черновик');
      expect(response?.text).toContain('правила носителей: +1');
      expect(response?.text).toContain('Не сохранено');
      const keyboard = JSON.stringify(response?.keyboard);
      expect(keyboard).toContain(BOT_CALLBACKS.ADMIN_PRICING_DRAFT);
      expect(keyboard).toContain('admin:catalog:create:confirm:media:draft');
      expect(keyboard).toContain('admin:catalog:create:cancel:media');
      expect(createMedia).not.toHaveBeenCalled();
    });

    it('adds the position to the current draft and shows the draft lifecycle', async () => {
      const createMedia = jest.fn().mockResolvedValue({
        state: 'ADDED_TO_DRAFT',
        item: { id: 'media-a3' },
        publishedVersion: 5,
      });
      const { service } = adminService({
        session: { state: 'ADMIN_PRICING_INPUT', flowData: mediaFlow },
        draft: { version: 5, rules: {} },
        catalogPricingAdmin: { createMedia },
      });

      const response = await service.process(
        callbackUpdate(41, 'admin:catalog:create:confirm:media:draft'),
      );

      expect(createMedia).toHaveBeenCalledWith(
        admin,
        expect.objectContaining({ target: 'DRAFT', priceKgs: '0' }),
      );
      expect(response?.text).toContain(
        'Сохранено в черновик — клиенты ещё не видят',
      );
    });

    it('publishes directly when no draft exists', async () => {
      const createMedia = jest.fn().mockResolvedValue({
        state: 'CREATED_ACTIVE_AND_PUBLISHED',
        item: { id: 'media-a3' },
        publishedVersion: 9,
      });
      const { service } = adminService({
        session: { state: 'ADMIN_PRICING_INPUT', flowData: mediaFlow },
        catalogPricingAdmin: { createMedia },
      });

      const response = await service.process(
        callbackUpdate(42, 'admin:catalog:create:confirm:media'),
      );

      expect(createMedia).toHaveBeenCalledWith(
        admin,
        expect.objectContaining({ target: 'PUBLISH' }),
      );
      expect(response?.text).toContain('Опубликовано — доступно клиентам');
    });

    it('re-check readiness is read-only and never runs the release', async () => {
      const check = jest
        .fn()
        .mockResolvedValue({ ready: true, checkedAt: new Date(), issues: [] });
      const reconcile = jest.fn();
      const repair = jest.fn();
      const { service } = adminService({
        catalogReadiness: { check, reconcile },
        catalogBootstrap: { repair },
      });

      const response = await service.process(
        callbackUpdate(43, BOT_CALLBACKS.ADMIN_CATALOG_READINESS),
      );

      expect(check).toHaveBeenCalledTimes(1);
      expect(reconcile).not.toHaveBeenCalled();
      expect(repair).not.toHaveBeenCalled();
      expect(JSON.stringify(response?.keyboard)).toContain(
        BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_DIAGNOSTICS,
      );
    });

    it('maps PUBLISHED_PRICING_REQUIRED to a real release action, not a generic conflict', async () => {
      const { ConflictException } = await import('@nestjs/common');
      const createMedia = jest
        .fn()
        .mockRejectedValue(new ConflictException('PUBLISHED_PRICING_REQUIRED'));
      const { service } = adminService({
        session: { state: 'ADMIN_PRICING_INPUT', flowData: mediaFlow },
        catalogPricingAdmin: { createMedia },
      });

      const response = await service.process(
        callbackUpdate(44, 'admin:catalog:create:confirm:media'),
      );

      expect(response?.text).toContain('Стартовый каталог ещё не применён');
      expect(response?.text).not.toContain('Состояние изменилось');
      expect(JSON.stringify(response?.keyboard)).toContain(
        BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_PREVIEW,
      );
    });

    it('shows release diagnostics with marker, versions and last safe error', async () => {
      const diagnostics = jest.fn().mockResolvedValue({
        preview: {
          state: 'DRIFTED',
          release: '2026-11-15.1',
          checksumPrefix: 'abcdef123456',
          changes: [{ code: 'A4_PRICE_MISSING', summary: 'x' }],
          publishedVersion: 4,
          draftVersion: null,
          retiresDraft: false,
        },
        marker: {
          release: '2026-11-15.1',
          checksumPrefix: 'abcdef123456',
          appliedAt: '2026-11-15T00:00:00.000Z',
          repairedAt: null,
        },
        verifyCode: 'CATALOG_VERIFY_A4_PRICE_MISSING',
        lastError: {
          code: 'CATALOG_RELEASE_DRIFTED',
          operation: 'deploy-release',
          at: '2026-11-15T01:00:00.000Z',
        },
      });
      const { service } = adminService({
        catalogReadiness: {
          check: jest.fn().mockResolvedValue({
            ready: false,
            checkedAt: new Date(),
            issues: [{ severity: 'BLOCKING' }],
          }),
        },
        catalogBootstrap: { diagnostics },
      });

      const response = await service.process(
        callbackUpdate(45, BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_DIAGNOSTICS),
      );

      expect(response?.text).toContain('CATALOG_VERIFY_A4_PRICE_MISSING');
      expect(response?.text).toContain('CATALOG_RELEASE_DRIFTED');
      expect(response?.text).toContain('v4');
      expect(response?.text).toContain('A4_PRICE_MISSING');
      expect(JSON.stringify(response?.keyboard)).toContain(
        BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_PREVIEW,
      );
    });
  });
});
