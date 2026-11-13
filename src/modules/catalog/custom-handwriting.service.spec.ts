import { Readable } from 'node:stream';
import { jest } from '@jest/globals';
import { PDFDocument } from 'pdf-lib';
import { HandwritingPreparationStatus } from '../../generated/prisma/enums.js';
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

  it('rejects a PDF with an invalid binary signature', async () => {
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
    };
    const storage = { put: jest.fn() };
    const service = new CustomHandwritingService(
      prisma as never,
      storage as never,
    );
    const body = Buffer.from('not-a-pdf');

    await expect(
      service.acceptSamples(user, 'profile-a', {
        originalName: 'samples.pdf',
        declaredMimeType: 'application/pdf',
        declaredSize: body.length,
        stream: Readable.from(body),
      }),
    ).rejects.toThrow('Invalid PDF signature');

    expect(storage.put).not.toHaveBeenCalled();
  });

  it('stores a valid PDF privately and creates an operator handoff', async () => {
    const preparationUpdate = jest.fn();
    const sourceCreate = jest.fn().mockResolvedValue({ id: 'source-a' });
    const transaction = {
      handwritingSourceFile: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: sourceCreate,
      },
      handwritingPreparation: { update: preparationUpdate },
      botNotification: { create: jest.fn() },
    };
    const prisma = {
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'profile-a',
          ownerId: 'user-a',
          name: 'Конспект',
          status: 'DRAFT',
          preparation: {
            id: 'preparation-a',
            status: HandwritingPreparationStatus.AWAITING_UPLOAD,
            storageKey: null,
          },
          assets: [],
        }),
      },
      user: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const storage = { put: jest.fn(), delete: jest.fn() };
    const service = new CustomHandwritingService(
      prisma as never,
      storage as never,
    );
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const body = Buffer.from(await pdf.save({ useObjectStreams: false }));

    const result = await service.acceptSamples(user, 'profile-a', {
      originalName: '../../unsafe.pdf',
      declaredMimeType: 'application/pdf',
      declaredSize: body.length,
      stream: Readable.from(body),
    });

    expect(result).toEqual({ pageCount: 1, templateVersion: 'HW-FONT-2.0' });
    expect(storage.put).toHaveBeenCalledWith(
      expect.any(Readable),
      expect.stringMatching(/^handwriting\/user-a\/profile-a\/client-pdf\//u),
      'application/pdf',
      body.length,
    );
    expect(sourceCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'CLIENT_PDF',
          detectedMimeType: 'application/pdf',
          uploadedByUserId: 'user-a',
        }),
      }),
    );
    expect(preparationUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.AWAITING_OPERATOR_TTF,
        }),
      }),
    );
  });

  it('generates a versioned PDF template instead of a JSON asset', async () => {
    const service = new CustomHandwritingService({} as never, {} as never);

    const body = await service.template('profile-a');

    expect(body.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const pdf = await PDFDocument.load(body);
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    expect(pdf.getTitle()).toContain('HW-FONT-2.0');
  });

  it('never auto-activates a legacy JSON job without operator review', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      handwritingPreparation: { updateMany },
    };
    const service = new CustomHandwritingService(prisma as never, {} as never);

    await service.processNext();

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        status: { in: ['PENDING', 'PROCESSING'] },
      },
      data: expect.objectContaining({
        status: 'AWAITING_OPERATOR_REVIEW',
        errorCode: 'LEGACY_ASSET_REVIEW_REQUIRED',
      }),
    });
  });
});
