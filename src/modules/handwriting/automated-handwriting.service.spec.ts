import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { ConflictException } from '@nestjs/common';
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

const PAID_AT = new Date('2026-11-17T10:00:00.000Z');
const PUBLISHED_PRICING = {
  rules: { customHandwritingSetupPrices: { CUSTOM_DEFAULT: '1500.00' } },
};

function profileWith(preparation: Record<string, unknown>) {
  return {
    id: 'profile-a',
    ownerId: user.id,
    type: 'CUSTOM',
    status: 'DRAFT',
    name: 'Мой почерк',
    previewStorageKey: null,
    preparation: {
      id: 'preparation-a',
      status: HandwritingPreparationStatus.AWAITING_UPLOAD,
      storageKey: null,
      templateSentAt: new Date('2026-11-17T09:00:00.000Z'),
      paidAt: null,
      ...preparation,
    },
    assets: [],
  };
}

function job(overrides: Record<string, unknown> = {}) {
  return {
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
    templateSentAt: new Date(),
    paidAt: PAID_AT,
    paidInvoiceId: 'invoice-a',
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
    ...overrides,
  };
}

async function onePagePdf(): Promise<Buffer> {
  // no creation date: the same call gives the same bytes (same sha256)
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.addPage();
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

function uploadHarness(
  preparation: Record<string, unknown>,
  options: {
    pricing?: unknown;
    paidUploads?: number;
    engineEnabled?: boolean;
    /** sha256 of the PDF uploaded last time */
    previousSha256?: string;
  } = {},
) {
  const previous =
    options.previousSha256 === undefined
      ? null
      : { sha256: options.previousSha256, version: 2 };
  const preparationUpdate = jest.fn().mockResolvedValue(undefined);
  const sourceCreate = jest.fn().mockResolvedValue({ id: 'source-a' });
  const transaction = {
    handwritingSourceFile: {
      findFirst: jest.fn().mockResolvedValue(previous),
      create: sourceCreate,
    },
    handwritingPreparation: { update: preparationUpdate },
    handwritingProfile: { update: jest.fn().mockResolvedValue(undefined) },
  };
  const prisma = {
    handwritingProfile: {
      findFirst: jest.fn().mockResolvedValue(profileWith(preparation)),
    },
    handwritingSourceFile: {
      count: jest.fn().mockResolvedValue(options.paidUploads ?? 0),
      findFirst: jest.fn().mockResolvedValue(previous),
    },
    pricingConfigurationVersion: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.pricing === undefined ? PUBLISHED_PRICING : options.pricing,
        ),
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
  const config =
    options.engineEnabled === false
      ? {
          get: (key: string) =>
            key === 'HANDWRITING_ENGINE_ENABLED' ? false : undefined,
        }
      : undefined;
  const service = new AutomatedHandwritingService(
    prisma as never,
    storage as never,
    {} as never,
    {} as never,
    config as never,
  );
  return { service, prisma, preparationUpdate, sourceCreate };
}

async function upload(service: AutomatedHandwritingService) {
  const body = await onePagePdf();
  return service.acceptSamples(user, 'profile-a', {
    originalName: 'samples.pdf',
    declaredMimeType: 'application/pdf',
    declaredSize: body.length,
    stream: Readable.from(body),
  });
}

function workerHarness(
  current: ReturnType<typeof job>,
  engine: Record<string, unknown>,
  options: { paidUploads?: number } = {},
) {
  const preparationUpdate = jest.fn().mockResolvedValue(undefined);
  const preparationUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
  const notification = jest.fn().mockResolvedValue(undefined);
  const audit = jest.fn().mockResolvedValue(undefined);
  const transaction = {
    handwritingPreparation: {
      update: preparationUpdate,
      updateMany: preparationUpdateMany,
      findUnique: jest.fn().mockResolvedValue({ paidAt: current.paidAt }),
    },
    handwritingProfile: { update: jest.fn().mockResolvedValue(undefined) },
    handwritingSourceFile: {
      count: jest.fn().mockResolvedValue(options.paidUploads ?? 0),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ id: 'admin-a' }) },
    adminAuditEvent: { create: audit },
    botNotification: { upsert: notification },
  };
  const findFirst = jest.fn().mockResolvedValue(current);
  const claim = jest.fn().mockResolvedValue({ count: 1 });
  const prisma = {
    handwritingPreparation: {
      findFirst,
      updateMany: claim,
    },
    pricingConfigurationVersion: {
      findFirst: jest.fn().mockResolvedValue(PUBLISHED_PRICING),
    },
    $transaction: jest.fn(
      async (callback: (value: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    ),
  };
  const service = new AutomatedHandwritingService(
    prisma as never,
    { delete: jest.fn().mockResolvedValue(undefined) } as never,
    {} as never,
    engine as never,
  );
  return {
    service,
    findFirst,
    claim,
    preparationUpdate,
    preparationUpdateMany,
    notification,
    audit,
  };
}

const precheckReport = {
  schemaVersion: 1,
  templateVersion: 'HW-SFF-3.1',
  reference: 'PROFILE-A',
  pageCount: 13,
  expectedPageCount: 13,
  problems: [],
};

describe('AutomatedHandwritingService', () => {
  describe('acceptSamples', () => {
    it('sends an accepted PDF to the precheck, not to generation', async () => {
      const { service, preparationUpdate } = uploadHarness({});

      const result = await upload(service);

      expect(result).toEqual({
        pageCount: 1,
        templateVersion: 'HW-SFF-6.0',
        status: HandwritingPreparationStatus.PRECHECKING,
      });
      expect(preparationUpdate).toHaveBeenCalledWith({
        where: { id: 'preparation-a' },
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.PRECHECKING,
          attempts: 0,
          storageKey: expect.stringMatching(/client-pdf/u),
        }),
      });
    });

    it('rejects a PDF when the template was never sent', async () => {
      const { service, preparationUpdate } = uploadHarness({
        templateSentAt: null,
      });

      await expect(upload(service)).rejects.toThrow(
        'HANDWRITING_TEMPLATE_NOT_SENT',
      );
      expect(preparationUpdate).not.toHaveBeenCalled();
    });

    it('does not take a PDF while the setup price is not published', async () => {
      const { service, preparationUpdate } = uploadHarness(
        {},
        { pricing: null },
      );

      await expect(upload(service)).rejects.toThrow(
        'HANDWRITING_SETUP_PRICE_UNAVAILABLE',
      );
      expect(preparationUpdate).not.toHaveBeenCalled();
    });

    it('skips the precheck when the engine is disabled (AWAITING_PAYMENT)', async () => {
      const { service, preparationUpdate } = uploadHarness(
        {},
        { engineEnabled: false },
      );

      const result = await upload(service);

      expect(result.status).toBe(HandwritingPreparationStatus.AWAITING_PAYMENT);
      expect(preparationUpdate).toHaveBeenCalledWith({
        where: { id: 'preparation-a' },
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.AWAITING_PAYMENT,
        }),
      });
    });

    it('keeps paidAt on a re-upload after payment', async () => {
      const { service, preparationUpdate } = uploadHarness(
        {
          status: HandwritingPreparationStatus.NEEDS_SAMPLES,
          paidAt: PAID_AT,
        },
        { pricing: null, paidUploads: 1 },
      );

      await upload(service);

      const call = preparationUpdate.mock.calls[0]?.[0] as {
        data: Record<string, unknown>;
      };
      expect(call.data.status).toBe(HandwritingPreparationStatus.PRECHECKING);
      expect(call.data).not.toHaveProperty('paidAt');
      expect(call.data).not.toHaveProperty('paidInvoiceId');
    });

    it('stops free re-uploads after HANDWRITING_MAX_PAID_RETRIES', async () => {
      const { service } = uploadHarness(
        { status: HandwritingPreparationStatus.FAILED, paidAt: PAID_AT },
        { paidUploads: 3 },
      );

      await expect(upload(service)).rejects.toThrow(
        'HANDWRITING_PAID_RETRIES_EXHAUSTED',
      );
    });

    it('checks the same PDF again after a correction without using a retry', async () => {
      const sha256 = createHash('sha256')
        .update(await onePagePdf())
        .digest('hex');
      const { service, preparationUpdate, sourceCreate } = uploadHarness(
        { status: HandwritingPreparationStatus.NEEDS_SAMPLES, paidAt: PAID_AT },
        { paidUploads: 3, previousSha256: sha256 },
      );

      await expect(upload(service)).resolves.toMatchObject({
        status: HandwritingPreparationStatus.PRECHECKING,
      });
      expect(sourceCreate).not.toHaveBeenCalled();
      expect(preparationUpdate).toHaveBeenCalled();
    });

    it('still refuses a duplicate PDF while the previous one is in work', async () => {
      const sha256 = createHash('sha256')
        .update(await onePagePdf())
        .digest('hex');
      const { service } = uploadHarness(
        {
          status: HandwritingPreparationStatus.AWAITING_CONFIRMATION,
          paidAt: PAID_AT,
        },
        { previousSha256: sha256 },
      );

      await expect(upload(service)).rejects.toThrow('already been submitted');
    });

    it('does not replace a PDF while generation is running', async () => {
      const { service } = uploadHarness({
        status: HandwritingPreparationStatus.PROCESSING,
        paidAt: PAID_AT,
      });

      await expect(upload(service)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('precheckNext', () => {
    const prechecking = (paidAt: Date | null) =>
      job({
        status: HandwritingPreparationStatus.PRECHECKING,
        paidAt,
        paidInvoiceId: paidAt === null ? null : 'invoice-a',
      });

    it('moves an unpaid, readable template to AWAITING_PAYMENT', async () => {
      const engine = {
        precheck: jest
          .fn()
          .mockResolvedValue({ status: 'OK', report: precheckReport }),
        process: jest.fn(),
      };
      const harness = workerHarness(prechecking(null), engine);

      await harness.service.precheckNext();

      expect(harness.preparationUpdateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          status: HandwritingPreparationStatus.PRECHECKING,
        }),
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.AWAITING_PAYMENT,
          attempts: 0,
        }),
      });
      expect(harness.audit).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'HANDWRITING_PRECHECK_PASSED',
        }),
      });
      expect(harness.notification).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            type: 'HANDWRITING_PRECHECK_PASSED',
            payload: expect.objectContaining({
              setupPaid: false,
              setupPriceKgs: '1500.00',
            }),
          }),
        }),
      );
      expect(engine.process).not.toHaveBeenCalled();
    });

    it('sends an already paid re-upload straight to PENDING', async () => {
      const engine = {
        precheck: jest
          .fn()
          .mockResolvedValue({ status: 'OK', report: precheckReport }),
      };
      const harness = workerHarness(prechecking(PAID_AT), engine);

      await harness.service.precheckNext();

      expect(harness.preparationUpdateMany).toHaveBeenCalledWith({
        where: expect.anything(),
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.PENDING,
        }),
      });
    });

    it('asks for a new PDF when the template is not readable', async () => {
      const problems = [
        { page: 2, character: null, code: 'MARKERS_NOT_FOUND' },
      ];
      const engine = {
        precheck: jest.fn().mockResolvedValue({
          status: 'NEEDS_CORRECTION',
          report: { ...precheckReport, problems },
        }),
      };
      const harness = workerHarness(prechecking(null), engine);

      await harness.service.precheckNext();

      expect(harness.preparationUpdateMany).toHaveBeenCalledWith({
        where: expect.anything(),
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.NEEDS_SAMPLES,
          storageKey: null,
          errorCode: 'TEMPLATE_PRECHECK_FAILED',
        }),
      });
      expect(harness.notification).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            type: 'HANDWRITING_NEEDS_CORRECTION',
            payload: expect.objectContaining({ stage: 'PRECHECK', problems }),
          }),
        }),
      );
    });
  });

  describe('processNext', () => {
    it('only selects and claims jobs with a confirmed setup payment', async () => {
      const engine = { process: jest.fn() };
      const harness = workerHarness(job(), engine);
      harness.findFirst.mockResolvedValue(null);

      await harness.service.processNext();

      expect(harness.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ paidAt: { not: null } }),
        }),
      );
      expect(engine.process).not.toHaveBeenCalled();
    });

    it('never claims an unpaid PENDING job, even if it was set by hand', async () => {
      const engine = { process: jest.fn() };
      const harness = workerHarness(job({ paidAt: null }), engine);

      await harness.service.processNext();

      expect(harness.claim).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: HandwritingPreparationStatus.PROCESSING,
          }),
        }),
      );
      expect(engine.process).not.toHaveBeenCalled();
    });

    it('adds the payment condition to the claim as well', async () => {
      const engine = {
        process: jest.fn().mockRejectedValue(new Error('boom')),
      };
      const harness = workerHarness(job(), engine);

      await harness.service.processNext();

      expect(harness.claim).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: 'preparation-a',
          paidAt: { not: null },
        }),
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.PROCESSING,
        }),
      });
    });

    it('persists real glyph validation problems without activating a font', async () => {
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
      const harness = workerHarness(job(), engine);

      await harness.service.processNext();

      expect(harness.preparationUpdate).toHaveBeenCalledWith({
        where: { id: 'preparation-a' },
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.NEEDS_SAMPLES,
          errorCode: 'GLYPH_CORRECTION_REQUIRED',
          missingGlyphs: ['Ж'],
        }),
      });
    });

    it('tells the client about every corrected upload, not only the first', async () => {
      const correction = () => ({
        process: jest.fn().mockResolvedValue({
          status: 'NEEDS_CORRECTION',
          report: {
            schemaVersion: 1,
            templateVersion: 'HW-SFF-5.0',
            reference: 'PROFILE-A',
            pageCount: 11,
            glyphCount: 175,
            requiredGlyphCount: 176,
            missingGlyphs: ['Ж'],
            problems: [{ page: 3, character: 'Ж', code: 'EMPTY_CELL' }],
          },
        }),
      });
      const keys: string[] = [];
      for (const storageKey of ['private/first.pdf', 'private/second.pdf']) {
        // every upload resets `attempts`, so the key must follow the upload
        const harness = workerHarness(job({ storageKey }), correction());
        await harness.service.processNext();
        const call = harness.notification.mock.calls.find(
          ([argument]) =>
            (argument as { create: { type: string } }).create.type ===
            'HANDWRITING_NEEDS_CORRECTION',
        );
        keys.push(
          (call?.[0] as { where: { idempotencyKey: string } }).where
            .idempotencyKey,
        );
      }

      expect(keys[0]).toMatch(/^handwriting-correction:/u);
      expect(keys[1]).not.toBe(keys[0]);
    });

    it('fails and alerts the admin once paid retries are used up', async () => {
      const engine = {
        process: jest.fn().mockResolvedValue({
          status: 'NEEDS_CORRECTION',
          report: {
            schemaVersion: 1,
            templateVersion: 'HW-SFF-3.1',
            reference: 'PROFILE-A',
            pageCount: 13,
            glyphCount: 168,
            requiredGlyphCount: 169,
            missingGlyphs: ['Ж'],
            problems: [{ page: 3, character: 'Ж', code: 'EMPTY_CELL' }],
          },
        }),
      };
      const harness = workerHarness(job(), engine, { paidUploads: 3 });

      await harness.service.processNext();

      expect(harness.preparationUpdate).toHaveBeenCalledWith({
        where: { id: 'preparation-a' },
        data: expect.objectContaining({
          status: HandwritingPreparationStatus.FAILED,
        }),
      });
      expect(harness.notification).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            userId: 'admin-a',
            type: 'HANDWRITING_SETUP_FAILED',
          }),
        }),
      );
    });
  });

  it('refuses the operator fallback while the setup is not paid', async () => {
    const prisma = {
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'profile-a',
          preparation: { paidAt: null, sourceFiles: [] },
        }),
      },
    };
    const service = new AutomatedHandwritingService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const admin = { ...user, role: 'ADMIN' } as const;
    const input = {
      originalName: 'font.ttf',
      declaredMimeType: 'font/ttf',
      declaredSize: 10,
      stream: Readable.from(Buffer.alloc(10)),
    };

    await expect(service.acceptTtf(admin, 'profile-a', input)).rejects.toThrow(
      'Handwriting setup is not paid',
    );
    await expect(
      service.acceptEngineeringAsset(admin, 'profile-a', input),
    ).rejects.toThrow('Handwriting setup is not paid');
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
    const audit = jest.fn().mockResolvedValue(undefined);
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
      adminAuditEvent: { create: audit },
      botNotification: { upsert: jest.fn().mockResolvedValue(undefined) },
    };
    const prisma = {
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue(
          profileWith({
            status: HandwritingPreparationStatus.AWAITING_CONFIRMATION,
            storageKey: 'private/candidate.sff.json',
            paidAt: PAID_AT,
          }),
        ),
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
    expect(audit).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'HANDWRITING_ASSET_ACTIVATED' }),
    });
    expect(storage.delete).toHaveBeenCalledWith('private/candidate.sff.json');
  });
});
