import { randomInt } from 'node:crypto';
import { Readable } from 'node:stream';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { validateEnvironment } from '../src/config/env.validation.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import type { User } from '../src/generated/prisma/client.js';
import {
  AutomatedHandwritingService,
  HANDWRITING_DELETE_IN_ORDER,
} from '../src/modules/handwriting/automated-handwriting.service.js';
import {
  OWN_ORDERS_PURGE_FORBIDDEN,
  OwnOrdersPurgeService,
} from '../src/modules/orders/own-orders-purge.service.js';
import { MemoryStorageAdapter } from '../src/modules/storage/adapters/memory-storage.adapter.js';

describe('administrator wipes own orders (integration)', () => {
  let prisma: PrismaService;
  let close: () => Promise<void>;
  let purge: OwnOrdersPurgeService;
  let handwriting: AutomatedHandwritingService;
  let admin: User;
  let client: User;
  const storage = new MemoryStorageAdapter();
  const suffix = randomInt(1, 1_000_000);

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
        DatabaseModule,
      ],
    }).compile();
    const application = module.createNestApplication();
    await application.init();
    close = () => application.close();
    prisma = application.get(PrismaService);
    purge = new OwnOrdersPurgeService(prisma, storage);
    handwriting = new AutomatedHandwritingService(
      prisma,
      storage,
      {} as never,
      {} as never,
    );
    admin = await prisma.user.create({
      data: { telegramId: BigInt(7_300_000_000 + suffix), role: 'ADMIN' },
    });
    client = await prisma.user.create({
      data: { telegramId: BigInt(7_400_000_000 + suffix) },
    });
  });

  afterAll(async () => {
    for (const user of [admin, client]) {
      const orders = await prisma.order.findMany({
        where: { userId: user.id },
        select: { id: true },
      });
      const byOrder = { orderId: { in: orders.map(({ id }) => id) } };
      const invoices = await prisma.invoice.findMany({
        where: byOrder,
        select: { id: true },
      });
      await prisma.paymentAttempt.deleteMany({
        where: { invoiceId: { in: invoices.map(({ id }) => id) } },
      });
      await prisma.invoice.deleteMany({ where: byOrder });
      await prisma.pricingAdjustment.deleteMany({ where: byOrder });
      await prisma.orderEvent.deleteMany({ where: byOrder });
      await prisma.orderFile.deleteMany({ where: byOrder });
      await prisma.order.deleteMany({ where: { userId: user.id } });
      await prisma.handwritingSourceFile.deleteMany({
        where: { uploadedByUserId: user.id },
      });
      await prisma.handwritingPreparation.deleteMany({
        where: { ownerId: user.id },
      });
      await prisma.handwritingProfile.deleteMany({
        where: { ownerId: user.id },
      });
    }
    await prisma.adminAuditEvent.deleteMany({
      where: { actorUserId: { in: [admin.id, client.id] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [admin.id, client.id] } },
    });
    await close();
  });

  async function font(owner: User) {
    const profile = await prisma.handwritingProfile.create({
      data: {
        ownerId: owner.id,
        type: 'CUSTOM',
        name: 'Тест',
        formatVersion: 1,
        status: 'ACTIVE',
      },
    });
    await prisma.handwritingPreparation.create({
      data: { profileId: profile.id, ownerId: owner.id, status: 'COMPLETED' },
    });
    return profile;
  }

  /** An order in production with a file, an event and a paid invoice. */
  async function order(owner: User, profileId: string) {
    const created = await prisma.order.create({
      data: {
        userId: owner.id,
        status: 'IN_PRODUCTION',
        handwritingProfileId: profileId,
      },
    });
    const key = `orders/${created.id}/source.docx`;
    await storage.put(Readable.from([Buffer.from('x')]), key, 'x', 1);
    const file = await prisma.orderFile.create({
      data: {
        orderId: created.id,
        originalName: 'a.docx',
        declaredMimeType: 'x',
        detectedMimeType: 'x',
        sizeBytes: 1n,
        sha256: 'a'.repeat(64),
        storageKey: key,
        status: 'READY',
      },
    });
    await prisma.orderEvent.create({
      data: {
        orderId: created.id,
        type: 'TEST',
        actorKind: 'USER',
        actorUserId: owner.id,
        metadata: {},
      },
    });
    const adjustment = await prisma.pricingAdjustment.create({
      data: {
        orderId: created.id,
        obligationKey: `test:${created.id}`,
        status: 'ACCEPTED',
        amountKgs: '100',
        breakdown: {},
        reason: 'TEST',
        approvedByUserId: owner.id,
        acceptedAt: new Date(),
      },
    });
    const issuedAt = new Date();
    const invoice = await prisma.invoice.create({
      data: {
        orderId: created.id,
        pricingAdjustmentId: adjustment.id,
        kind: 'SURCHARGE',
        obligationKey: adjustment.obligationKey,
        status: 'ISSUED',
        paymentMethod: 'BANK_CARD',
        amountKgs: '100',
        paymentDetailsSnapshot: {},
        priceSnapshot: {},
        issuedAt,
        expiresAt: new Date(issuedAt.getTime() + 600_000),
      },
    });
    await prisma.paymentAttempt.create({
      data: {
        invoiceId: invoice.id,
        method: 'BANK_CARD',
        receiptFileId: file.id,
      },
    });
    return { order: created, key };
  }

  it('refuses a non-administrator and leaves every order in place', async () => {
    const profile = await font(client);
    await order(client, profile.id);

    await expect(purge.purgeOwn(client)).rejects.toThrow(
      OWN_ORDERS_PURGE_FORBIDDEN,
    );
    await expect(purge.countOwn(client)).rejects.toThrow(
      OWN_ORDERS_PURGE_FORBIDDEN,
    );
    expect(await prisma.order.count({ where: { userId: client.id } })).toBe(1);
  });

  it('deletes only the administrator’s orders, then the font can be deleted', async () => {
    const adminFont = await font(admin);
    const mine = await order(admin, adminFont.id);
    await order(admin, adminFont.id);
    const clientFont = await font(client);
    const theirs = await order(client, clientFont.id);
    const clientBefore = await prisma.order.count({
      where: { userId: client.id },
    });

    // blocked before: an order in production holds the font
    await expect(handwriting.deleteOwn(admin, adminFont.id)).rejects.toThrow(
      HANDWRITING_DELETE_IN_ORDER,
    );
    expect(await purge.countOwn(admin)).toBe(2);

    await expect(purge.purgeOwn(admin)).resolves.toEqual({
      orders: 2,
      storageObjects: 2,
    });

    expect(await prisma.order.count({ where: { userId: admin.id } })).toBe(0);
    expect(await storage.stat(mine.key)).toBeNull();
    // the client keeps everything
    expect(await prisma.order.count({ where: { userId: client.id } })).toBe(
      clientBefore,
    );
    await expect(
      prisma.orderFile.count({ where: { orderId: theirs.order.id } }),
    ).resolves.toBe(1);
    expect(await storage.stat(theirs.key)).not.toBeNull();

    // and now the font goes through the regular flow
    await handwriting.deleteOwn(admin, adminFont.id);
    const deleted = await prisma.handwritingProfile.findUniqueOrThrow({
      where: { id: adminFont.id },
    });
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted.status).toBe('INACTIVE');
  });
});
