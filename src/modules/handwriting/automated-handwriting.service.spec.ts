import { Readable } from 'node:stream';
import { jest } from '@jest/globals';
import { PDFDocument } from 'pdf-lib';
import { HandwritingPreparationStatus } from '../../generated/prisma/enums.js';
import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { AutomatedHandwritingService } from './automated-handwriting.service.js';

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

describe('AutomatedHandwritingService', () => {
  it('queues an accepted PDF for the automatic worker', async () => {
    const preparationUpdate = jest.fn().mockResolvedValue(undefined);
    const transaction = {
      handwritingSourceFile: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'source-a' }),
      },
      handwritingPreparation: { update: preparationUpdate },
      handwritingProfile: { update: jest.fn().mockResolvedValue(undefined) },
    };
    const prisma = {
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'profile-a',
          ownerId: user.id,
          type: 'CUSTOM',
          status: 'DRAFT',
          previewStorageKey: null,
          preparation: {
            id: 'preparation-a',
            status: HandwritingPreparationStatus.AWAITING_UPLOAD,
            storageKey: null,
          },
          assets: [],
        }),
      },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const storage = {
      put: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AutomatedHandwritingService(
      prisma as never,
      storage as never,
      {} as never,
      {} as never,
    );
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const body = Buffer.from(await pdf.save({ useObjectStreams: false }));

    const result = await service.acceptSamples(user, 'profile-a', {
      originalName: 'samples.pdf',
      declaredMimeType: 'application/pdf',
      declaredSize: body.length,
      stream: Readable.from(body),
    });

    expect(result).toEqual({ pageCount: 1, templateVersion: 'HW-SFF-3.1' });
    expect(preparationUpdate).toHaveBeenCalledWith({
      where: { id: 'preparation-a' },
      data: expect.objectContaining({
        status: HandwritingPreparationStatus.PENDING,
        attempts: 0,
        storageKey: expect.stringMatching(/client-pdf/u),
      }),
    });
  });

  it('persists real glyph validation problems without activating a font', async () => {
    const job = {
      id: 'preparation-a',
      profileId: 'profile-a',
      ownerId: user.id,
      status: HandwritingPreparationStatus.PENDING,
      storageKey: 'private/submission.pdf',
      sampleSha256: null,
      sampleSizeBytes: null,
      detectedMimeType: null,
      preview: null,
      missingGlyphs: null,
      errorCode: null,
      attempts: 0,
      availableAt: new Date(),
      lockedAt: null,
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      profile: {
        id: 'profile-a',
        ownerId: user.id,
        type: 'CUSTOM',
        systemCode: null,
        name: 'Мой почерк',
        status: 'DRAFT',
        formatVersion: 1,
        previewStorageKey: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    };
    const preparationUpdate = jest.fn().mockResolvedValue(undefined);
    const transaction = {
      handwritingPreparation: { update: preparationUpdate },
      handwritingProfile: { update: jest.fn().mockResolvedValue(undefined) },
      botNotification: { upsert: jest.fn().mockResolvedValue(undefined) },
    };
    const prisma = {
      handwritingPreparation: {
        findFirst: jest.fn().mockResolvedValue(job),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const engine = {
      process: jest.fn().mockResolvedValue({
        status: 'NEEDS_CORRECTION',
        report: {
          schemaVersion: 1,
          templateVersion: 'HW-SFF-3.1',
          reference: 'PROFILE-A',
          pageCount: 10,
          glyphCount: 149,
          requiredGlyphCount: 150,
          missingGlyphs: ['Ж'],
          problems: [{ page: 3, character: 'Ж', code: 'EMPTY_CELL' }],
        },
      }),
    };
    const service = new AutomatedHandwritingService(
      prisma as never,
      { delete: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      engine as never,
    );

    await service.processNext();

    expect(preparationUpdate).toHaveBeenCalledWith({
      where: { id: job.id },
      data: expect.objectContaining({
        status: HandwritingPreparationStatus.NEEDS_SAMPLES,
        errorCode: 'GLYPH_CORRECTION_REQUIRED',
        missingGlyphs: ['Ж'],
      }),
    });
  });

  it('activates a complete approved SFF and completes preparation', async () => {
    const generatedAsset = loadSystemHandwritingAsset('INTER').asset;
    const candidate = Buffer.from(JSON.stringify(generatedAsset), 'utf8');
    const preparationUpdate = jest.fn().mockResolvedValue(undefined);
    const assetCreate = jest.fn().mockResolvedValue({
      id: 'asset-a',
      version: 1,
      sha256: 'asset-checksum',
    });
    const transaction = {
      handwritingPreparation: {
        findFirst: jest.fn().mockResolvedValue({ id: 'preparation-a' }),
        update: preparationUpdate,
      },
      handwritingAsset: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: assetCreate,
      },
      handwritingProfile: { update: jest.fn().mockResolvedValue(undefined) },
      order: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      orderEvent: { createMany: jest.fn() },
      botNotification: { upsert: jest.fn().mockResolvedValue(undefined) },
    };
    const prisma = {
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'profile-a',
          ownerId: user.id,
          type: 'CUSTOM',
          status: 'DRAFT',
          name: 'Мой почерк',
          previewStorageKey: 'private/preview.png',
          preparation: {
            id: 'preparation-a',
            status: HandwritingPreparationStatus.AWAITING_CONFIRMATION,
            storageKey: 'private/candidate.sff.json',
          },
          assets: [],
        }),
      },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const storage = {
      stat: jest.fn().mockResolvedValue({ size: candidate.length }),
      openReadStream: jest.fn().mockResolvedValue(Readable.from(candidate)),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AutomatedHandwritingService(
      prisma as never,
      storage as never,
      {} as never,
      {} as never,
    );

    await service.confirm(user, 'profile-a');

    expect(assetCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        profileId: 'profile-a',
        version: 1,
        status: 'ACTIVE',
      }),
    });
    expect(preparationUpdate).toHaveBeenCalledWith({
      where: { id: 'preparation-a' },
      data: expect.objectContaining({
        status: HandwritingPreparationStatus.COMPLETED,
        storageKey: null,
      }),
    });
    expect(storage.delete).toHaveBeenCalledWith('private/candidate.sff.json');
  });
});
