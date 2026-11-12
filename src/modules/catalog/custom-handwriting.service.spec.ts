import { Readable } from 'node:stream';
import { jest } from '@jest/globals';
import { HandwritingPreparationStatus } from '../../generated/prisma/enums.js';
import { createPrototypeHandwritingAsset } from '../compiler/handwriting/prototype-handwriting.asset.js';
import { CustomHandwritingService } from './custom-handwriting.service.js';

const user = {
  id: 'user-a',
  telegramId: 1n,
  username: null,
  firstName: null,
  lastName: null,
  languageCode: null,
  role: 'CLIENT',
  isBlocked: false,
  lastSeenAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
} as const;

describe('CustomHandwritingService', () => {
  it('always derives the custom profile owner from the authenticated user', async () => {
    const createProfile = jest.fn().mockResolvedValue({ id: 'profile-a' });
    const createPreparation = jest.fn();
    const prisma = {
      handwritingProfile: { count: jest.fn().mockResolvedValue(0) },
      $transaction: (callback: (transaction: unknown) => unknown) =>
        callback({
          handwritingProfile: { create: createProfile },
          handwritingPreparation: { create: createPreparation },
        }),
    };
    const service = new CustomHandwritingService(prisma as never, {} as never);

    await service.create(user, '  Конспект  ');

    expect(createProfile).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ownerId: 'user-a',
        type: 'CUSTOM',
        name: 'Конспект',
        status: 'DRAFT',
        formatVersion: 1,
      }),
    });
    expect(createPreparation).toHaveBeenCalledWith({
      data: { profileId: 'profile-a', ownerId: 'user-a' },
    });
  });

  it('does not store an incomplete sample and reports missing glyphs', async () => {
    const update = jest.fn();
    const prisma = {
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'profile-a',
          ownerId: 'user-a',
          status: 'DRAFT',
          preparation: {
            id: 'preparation-a',
            status: HandwritingPreparationStatus.AWAITING_UPLOAD,
            storageKey: null,
          },
          assets: [],
        }),
      },
      handwritingPreparation: { update },
    };
    const storage = { put: jest.fn() };
    const service = new CustomHandwritingService(
      prisma as never,
      storage as never,
    );
    const incomplete = createPrototypeHandwritingAsset();
    incomplete.glyphs = incomplete.glyphs.slice(0, 1);
    const body = Buffer.from(JSON.stringify(incomplete));

    const result = await service.acceptSamples(user, 'profile-a', {
      originalName: 'samples.json',
      declaredMimeType: 'application/json',
      declaredSize: body.length,
      stream: Readable.from(body),
    });

    expect(result.missingGlyphs.length).toBeGreaterThan(0);
    expect(storage.put).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.NEEDS_SAMPLES,
          errorCode: 'MISSING_REQUIRED_GLYPHS',
        }),
      }),
    );
  });

  it('stores a complete sample privately and waits for explicit confirmation', async () => {
    const update = jest.fn();
    const prisma = {
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'profile-a',
          ownerId: 'user-a',
          status: 'DRAFT',
          preparation: {
            id: 'preparation-a',
            status: HandwritingPreparationStatus.AWAITING_UPLOAD,
            storageKey: null,
          },
          assets: [],
        }),
      },
      handwritingPreparation: { update },
    };
    const storage = { put: jest.fn(), delete: jest.fn() };
    const service = new CustomHandwritingService(
      prisma as never,
      storage as never,
    );
    const body = Buffer.from(JSON.stringify(createPrototypeHandwritingAsset()));

    const result = await service.acceptSamples(user, 'profile-a', {
      originalName: '../../unsafe.json',
      declaredMimeType: 'application/octet-stream',
      declaredSize: body.length,
      stream: Readable.from(body),
    });

    expect(result.missingGlyphs).toEqual([]);
    expect(storage.put).toHaveBeenCalledWith(
      expect.any(Readable),
      expect.stringMatching(/^handwriting\/user-a\/profile-a\/samples\//u),
      'application/json',
      body.length,
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.AWAITING_CONFIRMATION,
          detectedMimeType: 'application/json',
        }),
      }),
    );
  });

  it('activates the owned profile only in the transaction that creates its asset', async () => {
    const body = Buffer.from(JSON.stringify(createPrototypeHandwritingAsset()));
    const assetCreate = jest
      .fn()
      .mockResolvedValue({ id: 'asset-a', version: 1 });
    const profileUpdate = jest.fn();
    const preparationUpdate = jest.fn();
    const notificationUpsert = jest.fn();
    const transaction = {
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'profile-a',
          ownerId: 'user-a',
          type: 'CUSTOM',
          name: 'Конспект',
        }),
        update: profileUpdate,
      },
      handwritingAsset: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn(),
        create: assetCreate,
      },
      handwritingPreparation: { update: preparationUpdate },
      botNotification: { upsert: notificationUpsert },
    };
    const prisma = {
      handwritingPreparation: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'preparation-a',
          profileId: 'profile-a',
          ownerId: 'user-a',
          status: 'PENDING',
          attempts: 0,
          storageKey: 'private/sample.json',
          createdAt: new Date(),
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const storage = {
      stat: jest.fn().mockResolvedValue({ size: body.length }),
      openReadStream: jest.fn().mockResolvedValue(Readable.from(body)),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const service = new CustomHandwritingService(
      prisma as never,
      storage as never,
    );

    await service.processNext();

    expect(assetCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        profileId: 'profile-a',
        schemaVersion: 1,
        status: 'ACTIVE',
      }),
    });
    expect(profileUpdate).toHaveBeenCalledWith({
      where: { id: 'profile-a' },
      data: { status: 'ACTIVE', formatVersion: 1 },
    });
    expect(preparationUpdate).toHaveBeenCalledWith({
      where: { id: 'preparation-a' },
      data: expect.objectContaining({
        status: 'COMPLETED',
        storageKey: null,
      }),
    });
    expect(notificationUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          userId: 'user-a',
          type: 'HANDWRITING_READY',
        }),
      }),
    );
  });
});
