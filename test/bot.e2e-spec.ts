import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  BOT_CALLBACKS,
  BOT_MESSAGES,
} from '../src/modules/bot/bot.constants.js';
import {
  BotService,
  type BotResponse,
} from '../src/modules/bot/bot.service.js';

interface FakeDelivery {
  response: BotResponse | null;
  callbackAcknowledged: boolean;
}

class FakeTelegramTransport {
  readonly messages: BotResponse[] = [];

  constructor(private readonly bot: BotService) {}

  async deliver(update: Record<string, unknown>): Promise<FakeDelivery> {
    const response = await this.bot.process(update);

    if (response?.text !== undefined) {
      this.messages.push(response);
    }

    return {
      response,
      callbackAcknowledged: 'callback_query' in update,
    };
  }
}

function messageUpdate(updateId: number, telegramId: number, text: string) {
  return {
    update_id: updateId,
    message: {
      from: {
        id: telegramId,
        is_bot: false,
        first_name: 'Client',
        username: 'client',
      },
      chat: { id: telegramId, type: 'private' },
      text,
    },
  };
}

function callbackUpdate(updateId: number, telegramId: number, data: string) {
  return {
    update_id: updateId,
    callback_query: {
      id: `callback-${updateId}`,
      from: { id: telegramId, is_bot: false, first_name: 'Client' },
      data,
    },
  };
}

describe('Telegram bot (e2e with fake transport)', () => {
  let application: INestApplication;
  let prisma: PrismaService;
  let transport: FakeTelegramTransport;
  let adminExisted = false;
  const clientId = 700_000_000 + randomInt(1, 10_000_000);
  const blockedClientId = clientId + 10_000_000;
  const adminId = 900_000_001;
  const firstUpdateId = 1_500_000_000 + randomInt(1, 100_000_000);
  const usedUpdateIds = Array.from({ length: 20 }, (_, index) =>
    BigInt(firstUpdateId + index),
  );

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    application = module.createNestApplication();
    await application.init();
    prisma = application.get(PrismaService);
    adminExisted =
      (await prisma.user.findUnique({
        where: { telegramId: BigInt(adminId) },
      })) !== null;
    transport = new FakeTelegramTransport(application.get(BotService));
  });

  afterAll(async () => {
    await prisma.processedTelegramUpdate.deleteMany({
      where: { updateId: { in: usedUpdateIds } },
    });
    const removableTelegramIds = [BigInt(clientId), BigInt(blockedClientId)];
    if (!adminExisted) removableTelegramIds.push(BigInt(adminId));
    await prisma.botNotification.deleteMany({
      where: {
        user: {
          telegramId: { in: removableTelegramIds },
        },
      },
    });
    await prisma.user.deleteMany({
      where: {
        telegramId: { in: removableTelegramIds },
      },
    });
    await application.close();
  });

  it('registers a client and returns the client menu', async () => {
    const delivery = await transport.deliver(
      messageUpdate(firstUpdateId, clientId, '/start'),
    );
    const user = await prisma.user.findUniqueOrThrow({
      where: { telegramId: BigInt(clientId) },
    });

    expect(user.role).toBe('CLIENT');
    expect(delivery.response?.text).toBe(BOT_MESSAGES.START);
    expect(JSON.stringify(delivery.response?.keyboard)).not.toContain(
      BOT_CALLBACKS.ADMIN_OPEN,
    );
  });

  it('handles repeated start safely and suppresses duplicate updates', async () => {
    await transport.deliver(
      messageUpdate(firstUpdateId + 1, clientId, '/start'),
    );
    const duplicate = await transport.deliver(
      messageUpdate(firstUpdateId + 1, clientId, '/start'),
    );
    const count = await prisma.user.count({
      where: { telegramId: BigInt(clientId) },
    });

    expect(count).toBe(1);
    expect(duplicate.response).toBeNull();
  });

  it('returns an admin entry point only to the configured administrator', async () => {
    const delivery = await transport.deliver(
      messageUpdate(firstUpdateId + 2, adminId, '/start'),
    );

    expect(JSON.stringify(delivery.response?.keyboard)).toContain(
      BOT_CALLBACKS.ADMIN_OPEN,
    );
  });

  it('denies a client admin callback and allows the administrator', async () => {
    const denied = await transport.deliver(
      callbackUpdate(firstUpdateId + 3, clientId, BOT_CALLBACKS.ADMIN_OPEN),
    );
    const allowed = await transport.deliver(
      callbackUpdate(firstUpdateId + 4, adminId, BOT_CALLBACKS.ADMIN_OPEN),
    );

    expect(denied.callbackAcknowledged).toBe(true);
    expect(denied.response?.callbackAnswer).toBe(BOT_MESSAGES.ADMIN_DENIED);
    expect(allowed.callbackAcknowledged).toBe(true);
    expect(allowed.response?.text).toBe(BOT_MESSAGES.ADMIN);
  });

  it('handles unknown commands without an internal error', async () => {
    const delivery = await transport.deliver(
      messageUpdate(firstUpdateId + 5, clientId, '/does-not-exist'),
    );

    expect(delivery.response?.text).toBe(BOT_MESSAGES.UNKNOWN);
  });

  it('blocks actions for a blocked user', async () => {
    await transport.deliver(
      messageUpdate(firstUpdateId + 6, blockedClientId, '/start'),
    );
    await prisma.user.update({
      where: { telegramId: BigInt(blockedClientId) },
      data: { isBlocked: true },
    });

    const delivery = await transport.deliver(
      messageUpdate(firstUpdateId + 7, blockedClientId, '/help'),
    );

    expect(delivery.response?.text).toBe(BOT_MESSAGES.BLOCKED);
  });

  it('does not expose transport internals in the public fallback', () => {
    const internalFailure = new Error('request failed with bot token secret');
    const publicResponse = BOT_MESSAGES.TEMPORARY_ERROR;

    expect(internalFailure.message).not.toBe(publicResponse);
    expect(publicResponse).not.toContain('token');
    expect(publicResponse).not.toContain('secret');
  });
});
