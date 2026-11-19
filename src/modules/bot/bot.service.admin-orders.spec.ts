import { jest } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { parseAdminOrderQuery } from './admin-orders.view.js';
import { BotService, type BotResponse } from './bot.service.js';

const ADMIN_TG = 900_000_002;
let sequence = 70_000;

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

function text(value: string) {
  sequence += 1;
  return {
    update_id: sequence,
    message: {
      message_id: sequence,
      from: { id: ADMIN_TG, is_bot: false, first_name: 'A' },
      chat: { id: ADMIN_TG, type: 'private' },
      text: value,
    },
  };
}

const CLIENT = {
  id: 'cmclientaccount0000000001',
  telegramId: 555_123_456n,
  username: 'ilia_hw',
  firstName: 'Илья',
  lastName: null,
  isBlocked: false,
};

const ORDERS = [
  {
    id: 'cmorder00000000000000001',
    publicId: '57b281ad-c94d-4ff2-b960-141f4faafa48',
    status: 'COMPLETED',
    createdAt: new Date('2026-11-19T10:00:00Z'),
    user: CLIENT,
  },
  {
    id: 'cmorder00000000000000002',
    publicId: '9a000000-0000-4000-8000-000000000002',
    status: 'AWAITING_PAYMENT',
    createdAt: new Date('2026-11-18T10:00:00Z'),
    user: {
      ...CLIENT,
      id: 'cmotherclient',
      username: null,
      firstName: 'Айгуль',
    },
  },
];

function harness() {
  let session: { state: string; flowData: unknown } | null = null;
  const findMany = jest
    .fn<(args: unknown) => Promise<typeof ORDERS>>()
    .mockResolvedValue(ORDERS);
  const count = jest
    .fn<(args: unknown) => Promise<number>>()
    .mockResolvedValue(ORDERS.length);
  const prisma = {
    processedTelegramUpdate: {
      create: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    botSession: {
      findFirst: asyncFn(() => session),
      findUnique: asyncFn(() => session),
      upsert: asyncFn(
        (args: { create: { state: string; flowData?: unknown } }) => {
          session = {
            state: args.create.state,
            flowData: args.create.flowData,
          };
          return session;
        },
      ),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    order: {
      count,
      findMany,
      findUnique: asyncFn(() => ({
        ...ORDERS[0],
        requestedDeadline: null,
        writingStyle: 'CURSIVE',
        user: CLIENT,
        tariffVersion: { displayName: 'Мед' },
        selectedMediaType: { displayName: 'Листы A5' },
        handwritingProfile: { name: 'Мой почерк' },
        invoices: [
          {
            kind: 'INITIAL',
            status: 'PAID',
            amountKgs: new Prisma.Decimal('300'),
          },
        ],
        productionJobs: [{ kind: 'INITIAL', status: 'FINISHED' }],
        deliveries: [{ type: 'FINAL_DELIVERY', status: 'CONFIRMED' }],
        analyses: [{ pageCount: 4, a5PageCount: 9 }],
      })),
    },
    $queryRaw: asyncFn(() => [{ id: ORDERS[0]!.id }]),
  };
  const users = {
    upsertTelegramUser: asyncFn(() => ({
      id: 'admin-user',
      telegramId: BigInt(ADMIN_TG),
      role: UserRole.ADMIN,
      isBlocked: false,
    })),
  };
  const adminGuard = { canActivate: asyncFn(() => true) };
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
  const positional: unknown[] = [prisma, users, adminGuard, logger];
  while (positional.length < 33) positional.push(undefined);
  const service = new (
    BotService as unknown as new (...args: unknown[]) => BotService
  )(...positional);
  return {
    prisma,
    findMany,
    run: async (update: unknown) =>
      (await service.process(update)) as BotResponse,
  };
}

describe('admin «Заказы» section', () => {
  it('lists every order with the client @username when nothing is typed', async () => {
    const h = harness();
    const screen = await h.run(callback('admin:orders'));
    expect(screen.text).toContain('Всего заказов: 2');
    expect(screen.text).toContain('57b281ad');
    expect(screen.text).toContain('@ilia_hw');
    expect(screen.text).toContain('tg://user?id=555123456');
    const keyboard = JSON.stringify(screen.keyboard);
    expect(keyboard).toContain('admin:orders:v:cmorder00000000000000001');
    expect(keyboard).toContain('57b281ad · @ilia_hw');
    // the order without a username shows the client's name
    expect(keyboard).toContain('9a000000 · Айгуль');
    expect(h.findMany.mock.calls[0]![0]).toMatchObject({ where: {} });
  });

  it('searches by the typed order ID and opens the only match', async () => {
    const h = harness();
    await h.run(callback('admin:orders'));
    h.prisma.order.count.mockResolvedValueOnce(1);
    h.findMany.mockResolvedValueOnce([ORDERS[0]!]);

    const screen = await h.run(text('#57b281ad'));

    expect(h.prisma.$queryRaw).toHaveBeenCalled();
    expect(screen.text).toContain(
      'Заказ</b> <code>57b281ad-c94d-4ff2-b960-141f4faafa48</code>',
    );
    expect(screen.text).toContain('@ilia_hw');
    expect(screen.text).toContain('Telegram ID: <code>555123456</code>');
    expect(screen.text).toContain(
      'Аккаунт: <code>cmclientaccount0000000001</code>',
    );
    expect(screen.text).toContain('Основной · 300');
    expect(screen.text).toContain('оплачен');
    expect(screen.text).toContain('выдача — подтверждено');
  });

  it('searches by the client @username', async () => {
    const h = harness();
    await h.run(callback('admin:orders'));
    await h.run(text('@Ilia_HW'));
    expect(h.findMany.mock.calls.at(-1)![0]).toMatchObject({
      where: {
        OR: [
          { user: { username: { equals: 'ilia_hw', mode: 'insensitive' } } },
        ],
      },
    });
  });
});

describe('order search text', () => {
  it('understands order IDs, Telegram IDs, usernames and account IDs', () => {
    expect(
      parseAdminOrderQuery('57B281AD-C94D-4FF2-B960-141F4FAAFA48'),
    ).toEqual({ publicId: '57b281ad-c94d-4ff2-b960-141f4faafa48' });
    expect(parseAdminOrderQuery('@ilia_hw')).toEqual({ username: 'ilia_hw' });
    expect(parseAdminOrderQuery('555123456')).toMatchObject({
      telegramId: 555123456n,
      publicIdPrefix: '555123456',
    });
    expect(parseAdminOrderQuery('cmclientaccount0000000001')).toMatchObject({
      internalId: 'cmclientaccount0000000001',
    });
    expect(parseAdminOrderQuery('   ')).toBeNull();
    expect(parseAdminOrderQuery('привет')).toBeNull();
  });
});
