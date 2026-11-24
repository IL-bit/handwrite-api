import { randomInt } from 'node:crypto';
import { Readable } from 'node:stream';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { validateEnvironment } from '../src/config/env.validation.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import type { User } from '../src/generated/prisma/client.js';
import type { OrderStatus } from '../src/generated/prisma/enums.js';
import {
  AutomatedHandwritingService,
  HANDWRITING_DELETE_IN_ORDER,
  HANDWRITING_DELETE_PROCESSING,
} from '../src/modules/handwriting/automated-handwriting.service.js';
import { MemoryStorageAdapter } from '../src/modules/storage/adapters/memory-storage.adapter.js';

describe('deletion of own handwriting (integration)', () => {
  let prisma: PrismaService;
  let close: () => Promise<void>;
  let service: AutomatedHandwritingService;
  let user: User;
  let stranger: User;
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
    service = new AutomatedHandwritingService(
      prisma,
      storage,
      {} as never,
      {} as never,
    );
    user = await prisma.user.create({
      data: { telegramId: BigInt(7_100_000_000 + suffix) },
    });
    stranger = await prisma.user.create({
      data: { telegramId: BigInt(7_200_000_000 + suffix) },
    });
  });

  afterAll(async () => {
    const owned = { ownerId: user.id };
    await prisma.order.deleteMany({ where: { userId: user.id } });
    await prisma.handwritingSourceFile.deleteMany({
      where: { uploadedByUserId: user.id },
    });
    await prisma.handwritingPreparation.deleteMany({ where: owned });
    await prisma.handwritingProfile.deleteMany({ where: owned });
    await close();
  });

  // one active draft per user is allowed: every case starts without orders
  beforeEach(async () => {
    await prisma.order.deleteMany({ where: { userId: user.id } });
  });

  async function font(
    status: 'AWAITING_PAYMENT' | 'PROCESSING' | 'COMPLETED',
    orderStatus?: OrderStatus,
  ) {
    const profile = await prisma.handwritingProfile.create({
      data: {
        ownerId: user.id,
        type: 'CUSTOM',
        name: 'Мой',
        formatVersion: 1,
        status: status === 'COMPLETED' ? 'ACTIVE' : 'DRAFT',
      },
    });
    const key = `handwriting/${profile.id}.pdf`;
    await storage.put(
      Readable.from([Buffer.from('x')]),
      key,
      'application/pdf',
      1,
    );
    await prisma.handwritingPreparation.create({
      data: {
        profileId: profile.id,
        ownerId: user.id,
        status,
        storageKey: key,
        sourceFiles: {
          create: {
            kind: 'CLIENT_PDF',
            version: 1,
            storageKey: key,
            sha256: 'a'.repeat(64),
            sizeBytes: 1n,
            detectedMimeType: 'application/pdf',
            uploadedByUserId: user.id,
          },
        },
      },
    });
    const order =
      orderStatus === undefined
        ? null
        : await prisma.order.create({
            data: {
              userId: user.id,
              status: orderStatus,
              handwritingProfileId: profile.id,
            },
          });
    return { profile, key, order };
  }

  it('hides the font, erases the samples and detaches a draft order', async () => {
    const { profile, key, order } = await font(
      'AWAITING_PAYMENT',
      'CONFIGURING',
    );

    await service.deleteOwn(user, profile.id);

    const ids = (await service.listOwn(user)).map(({ id }) => id);
    expect(ids).not.toContain(profile.id);
    await expect(service.getOwn(user, profile.id)).rejects.toThrow();
    expect(await storage.stat(key)).toBeNull();
    const preparation = await prisma.handwritingPreparation.findUniqueOrThrow({
      where: { profileId: profile.id },
      include: { sourceFiles: true },
    });
    expect(preparation).toMatchObject({
      status: 'CANCELLED',
      storageKey: null,
    });
    expect(preparation.sourceFiles[0]?.deletedAt).not.toBeNull();
    await expect(
      prisma.order.findUniqueOrThrow({ where: { id: order!.id } }),
    ).resolves.toMatchObject({ handwritingProfileId: null });
  });

  it('keeps a finished order pointing at the deleted font', async () => {
    const { profile, order } = await font('COMPLETED', 'COMPLETED');

    await service.deleteOwn(user, profile.id);

    await expect(
      prisma.order.findUniqueOrThrow({ where: { id: order!.id } }),
    ).resolves.toMatchObject({ handwritingProfileId: profile.id });
  });

  it.each(['AWAITING_PAYMENT', 'PAID', 'IN_PRODUCTION'] as const)(
    'refuses while an order is %s',
    async (status) => {
      const { profile, key } = await font('COMPLETED', status);

      await expect(service.deleteOwn(user, profile.id)).rejects.toThrow(
        HANDWRITING_DELETE_IN_ORDER,
      );
      expect(await storage.stat(key)).not.toBeNull();
    },
  );

  it('refuses while the font is being built, and to a stranger', async () => {
    const { profile } = await font('PROCESSING');

    await expect(service.deleteOwn(user, profile.id)).rejects.toThrow(
      HANDWRITING_DELETE_PROCESSING,
    );
    await expect(service.deleteOwn(stranger, profile.id)).rejects.toThrow(
      'Custom handwriting not found',
    );
  });
});
