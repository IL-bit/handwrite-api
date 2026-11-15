import { randomInt } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { OrderStatus, OrderUrgency } from '../src/generated/prisma/enums.js';
import type { CapacityEstimate } from '../src/modules/pricing/capacity-estimator.port.js';
import { CapacityService } from '../src/modules/pricing/capacity.service.js';

/*
 * Root cause of docs/development/fix-order-urgency-step-stall.md: the
 * reservation lock was taken with $queryRaw. pg_advisory_xact_lock() returns
 * `void`, which @prisma/adapter-pg cannot deserialize, so every fresh
 * reservation failed with a non-HTTP error that the bot turned into silence.
 */
describe('capacity reservation (integration)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  const telegramId = BigInt(1_900_000_000 + randomInt(1, 10_000_000));

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    prisma = module.get(PrismaService);
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { telegramId },
      select: { id: true },
    });
    const userIds = users.map((user) => user.id);
    const orders = await prisma.order.findMany({
      where: { userId: { in: userIds } },
      select: { id: true },
    });
    const orderIds = orders.map((order) => order.id);
    await prisma.capacityReservation.deleteMany({
      where: { orderId: { in: orderIds } },
    });
    await prisma.orderEvent.deleteMany({
      where: { orderId: { in: orderIds } },
    });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await module.close();
  });

  it('documents that $queryRaw cannot read the void advisory-lock result', async () => {
    await expect(
      prisma.$transaction(
        (transaction) =>
          transaction.$queryRaw`SELECT pg_advisory_xact_lock(${2_026_111_499})`,
      ),
    ).rejects.toThrow();
  });

  it('holds a reservation through the advisory lock on a real database', async () => {
    const user = await prisma.user.create({ data: { telegramId } });
    const requestedDeadline = new Date(Date.now() + 48 * 3_600_000);
    const order = await prisma.order.create({
      data: {
        userId: user.id,
        status: OrderStatus.CONFIGURING,
        urgency: OrderUrgency.STANDARD,
        requestedDeadline,
      },
    });
    const estimate: CapacityEstimate = {
      status: 'FEASIBLE',
      requestedDeadline: requestedDeadline.toISOString(),
      earliestFeasibleCompletion: new Date(
        Date.now() + 3 * 3_600_000,
      ).toISOString(),
      calculatedAt: new Date().toISOString(),
      sourceVersion: 'integration-test',
      estimatedDurationSeconds: 1_800,
      inputSnapshot: { pageCount: 2 },
    };
    const capacity = new CapacityService(prisma, {
      estimate: () => Promise.resolve(estimate),
    });

    const first = await capacity.reserve(user, order.id);
    const repeated = await capacity.reserve(user, order.id);

    expect(first.reservation?.status).toBe('HELD');
    expect(repeated.reservation?.id).toBe(first.reservation?.id);
    await expect(
      prisma.capacityReservation.count({
        where: { orderId: order.id, status: 'HELD' },
      }),
    ).resolves.toBe(1);
  });
});
