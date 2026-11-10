import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { OrderUrgency } from '../src/generated/prisma/enums.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';

describe('orders (integration)', () => {
  let application: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  const telegramId = BigInt(1_800_000_000 + randomInt(1, 10_000_000));
  const otherTelegramId = telegramId + 10_000_000n;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    application = module.createNestApplication();
    await application.init();
    prisma = application.get(PrismaService);
    orders = application.get(OrdersService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { telegramId: { in: [telegramId, otherTelegramId] } },
      select: { id: true },
    });
    const userIds = users.map((user) => user.id);
    const orderRows = await prisma.order.findMany({
      where: { userId: { in: userIds } },
      select: { id: true },
    });
    const orderIds = orderRows.map((order) => order.id);
    await prisma.botSession.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.orderEvent.deleteMany({
      where: { orderId: { in: orderIds } },
    });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await application.close();
  });

  it('creates one active draft under concurrent commands and enforces ownership', async () => {
    const user = await prisma.user.create({ data: { telegramId } });
    const other = await prisma.user.create({
      data: { telegramId: otherTelegramId },
    });
    const [first, second] = await Promise.all([
      orders.createOrGetDraft(user, `test:${telegramId}:1`),
      orders.createOrGetDraft(user, `test:${telegramId}:2`),
    ]);

    expect(first.id).toBe(second.id);
    await expect(orders.getSummary(other, first.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await orders.cancel(user, first.id, `test:${telegramId}:cancel`);
    await expect(
      orders.configure(
        user,
        first.id,
        { urgency: OrderUrgency.STANDARD },
        'late',
      ),
    ).rejects.toThrow('Order cannot be changed');
  });
});
