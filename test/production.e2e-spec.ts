import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { OrderStatus } from '../src/generated/prisma/enums.js';
import { BOT_MESSAGES } from '../src/modules/bot/bot.constants.js';
import { BotService } from '../src/modules/bot/bot.service.js';
import { ProductionApplicationService } from '../src/modules/production/production-application.service.js';

function commandUpdate(updateId: number, telegramId: number, text: string) {
  return {
    update_id: updateId,
    message: {
      from: {
        id: telegramId,
        is_bot: false,
        first_name: 'Production test',
      },
      chat: { id: telegramId, type: 'private' },
      text,
    },
  };
}

describe('production queue (e2e)', () => {
  let application: INestApplication;
  let prisma: PrismaService;
  let bot: BotService;
  let production: ProductionApplicationService;
  let adminExisted = false;
  const suffix = randomInt(1, 1_000_000);
  const adminTelegramId = 900_000_001;
  const clientTelegramId = 8_000_000_000 + suffix;
  const firstUpdateId = 1_800_000_000 + suffix;
  let orderId = '';

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    application = module.createNestApplication();
    await application.init();
    prisma = application.get(PrismaService);
    bot = application.get(BotService);
    production = application.get(ProductionApplicationService);
    adminExisted =
      (await prisma.user.findUnique({
        where: { telegramId: BigInt(adminTelegramId) },
      })) !== null;
    await bot.process(commandUpdate(firstUpdateId, adminTelegramId, '/start'));
    const client = await prisma.user.create({
      data: { telegramId: BigInt(clientTelegramId) },
    });
    const order = await prisma.order.create({
      data: { userId: client.id, status: OrderStatus.PAID },
    });
    orderId = order.id;
    await production.ensureInitialForPaidOrder(order.id);
  });

  afterAll(async () => {
    await prisma.productionJob.deleteMany({ where: { orderId } });
    await prisma.orderEvent.deleteMany({ where: { orderId } });
    await prisma.order.deleteMany({ where: { id: orderId } });
    await prisma.processedTelegramUpdate.deleteMany({
      where: {
        updateId: {
          in: [
            BigInt(firstUpdateId),
            BigInt(firstUpdateId + 1),
            BigInt(firstUpdateId + 2),
          ],
        },
      },
    });
    const removableTelegramIds = [BigInt(clientTelegramId)];
    if (!adminExisted) removableTelegramIds.push(BigInt(adminTelegramId));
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

  it('shows the paid order in the explainable admin queue', async () => {
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    const response = await bot.process(
      commandUpdate(firstUpdateId + 1, adminTelegramId, '/production_queue'),
    );
    expect(response?.text).toContain(order.publicId);
    expect(response?.text).toContain('STANDARD');
    expect(response?.text).toContain('slack');
  });

  it('does not expose the production queue to a client', async () => {
    const response = await bot.process(
      commandUpdate(firstUpdateId + 2, clientTelegramId, '/production_queue'),
    );
    expect(response?.text).toBe(BOT_MESSAGES.ADMIN_DENIED);
  });
});
