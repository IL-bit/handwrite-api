import { randomInt } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import type { Prisma } from '../src/generated/prisma/client.js';
import { validateEnvironment } from '../src/config/env.validation.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  OrderStatus,
  OrderUrgency,
  PlotterProfileStatus,
} from '../src/generated/prisma/enums.js';
import { ProductionApplicationService } from '../src/modules/production/production-application.service.js';
import { ProductionQueueService } from '../src/modules/production/production-queue.service.js';
import { createTestPlotterProfile } from './fixtures/plotter-profile.js';
import { plotterProfileChecksum } from '../src/modules/production/plotter-profile.validation.js';

describe('production (integration)', () => {
  let prisma: PrismaService;
  let production: ProductionApplicationService;
  let close: () => Promise<void>;
  const suffix = randomInt(1, 1_000_000);
  let userId = '';
  let orderId = '';
  let profileId = '';

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
        DatabaseModule,
      ],
      providers: [ProductionApplicationService],
    }).compile();
    const application = module.createNestApplication();
    await application.init();
    close = () => application.close();
    prisma = application.get(PrismaService);
    production = application.get(ProductionApplicationService);
    const user = await prisma.user.create({
      data: { telegramId: BigInt(7_000_000_000 + suffix) },
    });
    userId = user.id;
    const order = await prisma.order.create({
      data: {
        userId,
        status: OrderStatus.PAID,
        urgency: OrderUrgency.EXPRESS,
        requestedDeadline: new Date(Date.now() + 86_400_000),
      },
    });
    orderId = order.id;
    const configuration = createTestPlotterProfile();
    const profile = await prisma.plotterProfile.create({
      data: {
        plotterCode: `TEST_${suffix}`,
        version: 1,
        status: PlotterProfileStatus.VERIFIED,
        firmwareName: 'GRBL',
        firmwareVersion: '1.1-test',
        configuration: configuration as unknown as Prisma.InputJsonValue,
        configurationChecksum: plotterProfileChecksum(configuration),
        verifiedAt: new Date(),
      },
    });
    profileId = profile.id;
  });

  afterAll(async () => {
    await prisma.productionJob.deleteMany({ where: { orderId } });
    await prisma.orderEvent.deleteMany({ where: { orderId } });
    await prisma.order.deleteMany({ where: { id: orderId } });
    await prisma.plotterProfile.deleteMany({ where: { id: profileId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await close();
  });

  it('creates one initial queue job for concurrent payment delivery', async () => {
    const [first, second] = await Promise.all([
      production.ensureInitialForPaidOrder(orderId),
      production.ensureInitialForPaidOrder(orderId),
    ]);
    expect(first.id).toBe(second.id);
    expect(await prisma.productionJob.count({ where: { orderId } })).toBe(1);
    await expect(
      prisma.order.findUniqueOrThrow({ where: { id: orderId } }),
    ).resolves.toMatchObject({ status: OrderStatus.QUEUED });
  });

  it('clears a job in work by force and returns it to the queue', async () => {
    const admin = await prisma.user.create({
      data: { telegramId: BigInt(7_300_000_000 + suffix), role: 'ADMIN' },
    });
    const job = await prisma.productionJob.findFirstOrThrow({
      where: { orderId },
    });
    const run = await prisma.productionRun.create({
      data: {
        productionJobId: job.id,
        attemptNumber: 1,
        status: 'RUNNING',
        checklistSnapshot: {},
        plotterProfileChecksum: 'a'.repeat(64),
        startedByUserId: admin.id,
      },
    });
    await prisma.productionJob.update({
      where: { id: job.id },
      data: { status: 'PRINTING' },
    });

    // The confirmation was shown before the job existed: it is not cleared.
    await production.forceClear(admin, new Date(job.createdAt.getTime() - 1));
    await expect(
      prisma.productionJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).resolves.toMatchObject({ status: 'PRINTING' });

    await production.forceClear(admin, new Date());
    await expect(
      prisma.productionJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).resolves.toMatchObject({ status: 'CANCELLED' });
    await expect(
      prisma.productionRun.findUniqueOrThrow({ where: { id: run.id } }),
    ).resolves.toMatchObject({ status: 'ABORTED' });
    await expect(
      prisma.order.findUniqueOrThrow({ where: { id: orderId } }),
    ).resolves.toMatchObject({ status: OrderStatus.QUEUED });

    const queue = new ProductionQueueService(prisma);
    expect((await queue.listCleared()).map(({ id }) => id)).toContain(job.id);

    await production.restoreCleared(admin, job.id);
    await expect(
      prisma.productionJob.findUniqueOrThrow({ where: { id: job.id } }),
    ).resolves.toMatchObject({ status: 'QUEUED', cancelledAt: null });

    await prisma.productionRun.deleteMany({
      where: { productionJobId: job.id },
    });
  });

  it('keeps verified plotter profile configuration immutable in PostgreSQL', async () => {
    await expect(
      prisma.plotterProfile.update({
        where: { id: profileId },
        data: { firmwareVersion: 'mutated' },
      }),
    ).rejects.toThrow();
  });
});
