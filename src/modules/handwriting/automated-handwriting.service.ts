import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PDFDocument } from 'pdf-lib';
import {
  Prisma,
  type HandwritingPreparation,
  type HandwritingProfile,
  type User,
} from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingPreparationStatus,
  HandwritingProfileStatus,
  HandwritingSourceKind,
  OrderActorKind,
  OrderStatus,
  ProductionHoldReason,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import { parseHandwritingAsset } from '../compiler/handwriting/handwriting-engine.js';
import { SUPPORTED_HANDWRITING_CHARACTERS } from '../compiler/handwriting/prototype-handwriting.asset.js';
import {
  CustomHandwritingService,
  type IncomingHandwritingSamples,
} from '../catalog/custom-handwriting.service.js';
import { FontSourceAdapter } from '../catalog/font-source.adapter.js';
import {
  HandwritingProcessingEngine,
  type HandwritingQualityReport,
  HandwritingWorkerException,
} from './handwriting-processing.engine.js';

const TEMPLATE_VERSION = 'HW-SFF-3.1';
const MAX_PDF_PAGES = 20;
const MAX_ASSET_SIZE = 2_000_000;
const PDF_MIME_TYPES = new Set(['application/pdf', 'application/octet-stream']);

type ProcessingJob = HandwritingPreparation & { profile: HandwritingProfile };

@Injectable()
export class AutomatedHandwritingService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly legacy: CustomHandwritingService;
  private readonly templateCache = new Map<
    string,
    { body: Buffer; checksum: string }
  >();
  private workerTimer?: NodeJS.Timeout;
  private readonly engineEnabled: boolean;
  private readonly maxPdfSize: number;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly fontSource: FontSourceAdapter,
    private readonly processingEngine: HandwritingProcessingEngine,
    @Optional() config?: ConfigService<EnvironmentVariables, true>,
  ) {
    this.legacy = new CustomHandwritingService(prisma, storage, fontSource);
    this.engineEnabled =
      config?.get('HANDWRITING_ENGINE_ENABLED', { infer: true }) ?? true;
    this.maxPdfSize =
      config?.get('HANDWRITING_MAX_PDF_SIZE_BYTES', { infer: true }) ??
      20_000_000;
  }

  onApplicationBootstrap(): void {
    if (!this.engineEnabled) return;
    this.workerTimer = setInterval(
      () => void this.processNext().catch(() => undefined),
      5_000,
    );
    this.workerTimer.unref();
    void this.processNext().catch(() => undefined);
  }

  onApplicationShutdown(): void {
    if (this.workerTimer !== undefined) clearInterval(this.workerTimer);
  }

  create(user: User, name: string) {
    return this.legacy.create(user, name);
  }

  listOwn(user: User) {
    return this.legacy.listOwn(user);
  }

  getOwn(user: User, profileId: string) {
    return this.legacy.getOwn(user, profileId);
  }

  rename(user: User, profileId: string, name: string) {
    return this.legacy.rename(user, profileId, name);
  }

  disable(user: User, profileId: string) {
    return this.legacy.disable(user, profileId);
  }

  getForAdmin(admin: User, profileId: string) {
    return this.legacy.getForAdmin(admin, profileId);
  }

  downloadSource(admin: User, profileId: string, kind: HandwritingSourceKind) {
    return this.legacy.downloadSource(admin, profileId, kind);
  }

  acceptTtf(admin: User, profileId: string, input: IncomingHandwritingSamples) {
    return this.legacy.acceptTtf(admin, profileId, input);
  }

  acceptEngineeringAsset(
    admin: User,
    profileId: string,
    input: IncomingHandwritingSamples,
  ) {
    return this.legacy.acceptEngineeringAsset(admin, profileId, input);
  }

  async template(profileId: string): Promise<Buffer> {
    return (await this.templateArtifact(profileId)).body;
  }

  async templateArtifact(
    profileId: string,
  ): Promise<{ body: Buffer; version: string; checksum: string }> {
    const reference = HandwritingProcessingEngine.reference(profileId);
    const cached = this.templateCache.get(reference);
    if (cached !== undefined) return { ...cached, version: TEMPLATE_VERSION };
    const body = await this.processingEngine.generateTemplate(profileId);
    const checksum = createHash('sha256').update(body).digest('hex');
    this.templateCache.set(reference, { body, checksum });
    return { body, version: TEMPLATE_VERSION, checksum };
  }

  async acceptSamples(
    user: User,
    profileId: string,
    input: IncomingHandwritingSamples,
  ): Promise<{ pageCount: number; templateVersion: string }> {
    const profile = await this.getOwn(user, profileId);
    const preparation = profile.preparation;
    if (
      preparation === null ||
      !(
        [
          HandwritingPreparationStatus.AWAITING_UPLOAD,
          HandwritingPreparationStatus.AWAITING_CONFIRMATION,
          HandwritingPreparationStatus.NEEDS_SAMPLES,
          HandwritingPreparationStatus.FAILED,
        ] as HandwritingPreparationStatus[]
      ).includes(preparation.status)
    ) {
      throw new ConflictException('Handwriting samples cannot be replaced now');
    }
    if (
      extname(input.originalName).toLowerCase() !== '.pdf' ||
      !PDF_MIME_TYPES.has(input.declaredMimeType) ||
      !Number.isSafeInteger(input.declaredSize) ||
      input.declaredSize <= 0 ||
      input.declaredSize > this.maxPdfSize
    ) {
      throw new BadRequestException('One PDF template is required');
    }
    const body = await this.readLimited(
      input.stream,
      input.declaredSize,
      this.maxPdfSize,
    );
    if (body.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new BadRequestException('Invalid PDF signature');
    }
    let pageCount: number;
    try {
      const pdf = await PDFDocument.load(body, {
        ignoreEncryption: false,
        throwOnInvalidObject: true,
        updateMetadata: false,
      });
      pageCount = pdf.getPageCount();
    } catch {
      throw new BadRequestException('Invalid or encrypted PDF');
    }
    if (pageCount < 1 || pageCount > MAX_PDF_PAGES) {
      throw new BadRequestException('PDF page count is not allowed');
    }
    const storageKey = `handwriting/${user.id}/${profile.id}/client-pdf/${randomUUID()}.pdf`;
    const bodyChecksum = createHash('sha256').update(body).digest('hex');
    const oldCandidateKey =
      preparation.status === HandwritingPreparationStatus.AWAITING_CONFIRMATION
        ? preparation.storageKey
        : null;
    const oldPreviewKey =
      preparation.status === HandwritingPreparationStatus.AWAITING_CONFIRMATION
        ? profile.previewStorageKey
        : null;
    await this.storage.put(
      Readable.from(body),
      storageKey,
      'application/pdf',
      body.length,
    );
    try {
      await this.prisma.$transaction(async (transaction) => {
        const latest = await transaction.handwritingSourceFile.findFirst({
          where: {
            preparationId: preparation.id,
            kind: HandwritingSourceKind.CLIENT_PDF,
          },
          orderBy: { version: 'desc' },
        });
        if (latest?.sha256 === bodyChecksum) {
          throw new ConflictException(
            'This PDF has already been submitted for processing',
          );
        }
        await transaction.handwritingSourceFile.create({
          data: {
            preparationId: preparation.id,
            kind: HandwritingSourceKind.CLIENT_PDF,
            version: (latest?.version ?? 0) + 1,
            storageKey,
            sha256: bodyChecksum,
            sizeBytes: BigInt(body.length),
            detectedMimeType: 'application/pdf',
            pageCount,
            templateVersion: TEMPLATE_VERSION,
            uploadedByUserId: user.id,
          },
        });
        await transaction.handwritingPreparation.update({
          where: { id: preparation.id },
          data: {
            status: HandwritingPreparationStatus.PENDING,
            storageKey,
            attempts: 0,
            availableAt: new Date(),
            errorCode: null,
            missingGlyphs: [],
            lockedAt: null,
            completedAt: null,
            preview: Prisma.DbNull,
          },
        });
        await transaction.handwritingProfile.update({
          where: { id: profile.id },
          data: { previewStorageKey: null },
        });
      });
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
    await Promise.allSettled(
      [oldCandidateKey, oldPreviewKey]
        .filter((key): key is string => key !== null && key !== storageKey)
        .map((key) => this.storage.delete(key)),
    );
    return { pageCount, templateVersion: TEMPLATE_VERSION };
  }

  async confirm(user: User, profileId: string): Promise<void> {
    const profile = await this.getOwn(user, profileId);
    const preparation = profile.preparation;
    if (
      preparation === null ||
      preparation.status !==
        HandwritingPreparationStatus.AWAITING_CONFIRMATION ||
      preparation.storageKey === null
    ) {
      throw new ConflictException('Handwriting preview is stale');
    }
    const candidateKey = preparation.storageKey;
    const stat = await this.storage.stat(candidateKey);
    if (stat === null || stat.size <= 0 || stat.size > MAX_ASSET_SIZE) {
      throw new ConflictException('Handwriting candidate is unavailable');
    }
    const body = await this.readLimited(
      await this.storage.openReadStream(candidateKey),
      stat.size,
      MAX_ASSET_SIZE,
    );
    let asset: ReturnType<typeof parseHandwritingAsset>;
    try {
      asset = parseHandwritingAsset(
        JSON.parse(body.toString('utf8')) as unknown,
      );
    } catch {
      throw new ConflictException('Handwriting candidate is invalid');
    }
    const present = new Set(asset.glyphs.map((glyph) => glyph.unicodeSequence));
    if (
      [...SUPPORTED_HANDWRITING_CHARACTERS].some((item) => !present.has(item))
    ) {
      throw new ConflictException('Handwriting candidate is incomplete');
    }
    await this.activateCandidate(user, profile, preparation, asset);
    await this.storage.delete(candidateKey).catch(() => undefined);
  }

  async previewForUser(
    user: User,
    profileId: string,
  ): Promise<{ body: Readable; filename: string } | null> {
    const profile = await this.getOwn(user, profileId);
    if (profile.previewStorageKey === null) return null;
    const stat = await this.storage.stat(profile.previewStorageKey);
    if (stat === null || stat.size <= 0 || stat.size > 10_000_000) return null;
    return {
      body: await this.storage.openReadStream(profile.previewStorageKey),
      filename: `handwriting-${profile.id}-preview.png`,
    };
  }

  async processNext(): Promise<void> {
    const staleBefore = new Date(Date.now() - 15 * 60 * 1_000);
    await this.prisma.handwritingPreparation.updateMany({
      where: {
        status: HandwritingPreparationStatus.PROCESSING,
        attempts: { gte: 5 },
        lockedAt: { lt: staleBefore },
      },
      data: {
        status: HandwritingPreparationStatus.FAILED,
        lockedAt: null,
        errorCode: 'HANDWRITING_JOB_LEASE_EXHAUSTED',
      },
    });
    const job = await this.prisma.handwritingPreparation.findFirst({
      where: {
        attempts: { lt: 5 },
        storageKey: { not: null },
        availableAt: { lte: new Date() },
        OR: [
          { status: HandwritingPreparationStatus.PENDING },
          {
            status: HandwritingPreparationStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
      include: { profile: true },
    });
    if (job === null || job.storageKey === null) return;
    const claimed = await this.prisma.handwritingPreparation.updateMany({
      where: {
        id: job.id,
        attempts: job.attempts,
        storageKey: job.storageKey,
        OR: [
          { status: HandwritingPreparationStatus.PENDING },
          {
            status: HandwritingPreparationStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      data: {
        status: HandwritingPreparationStatus.PROCESSING,
        attempts: { increment: 1 },
        lockedAt: new Date(),
        errorCode: null,
      },
    });
    if (claimed.count !== 1) return;
    try {
      const result = await this.processingEngine.process(
        job.storageKey,
        job.profileId,
      );
      if (result.status === 'NEEDS_CORRECTION') {
        await this.saveCorrectionResult(job, result.report);
      } else {
        await this.savePreviewResult(
          job,
          result.asset,
          result.preview,
          result.report,
        );
      }
    } catch (error) {
      const correctable =
        error instanceof HandwritingWorkerException &&
        [
          'INVALID_PDF_SIZE',
          'INVALID_PDF',
          'PAGE_COUNT_MISMATCH',
          'TEMPLATE_REFERENCE_MISMATCH',
          'MARKERS_NOT_FOUND',
        ].includes(error.code);
      if (correctable && error instanceof HandwritingWorkerException) {
        await this.prisma.handwritingPreparation.update({
          where: { id: job.id },
          data: {
            status: HandwritingPreparationStatus.NEEDS_SAMPLES,
            storageKey: null,
            lockedAt: null,
            errorCode: error.code,
            preview: error.details as Prisma.InputJsonValue,
          },
        });
        return;
      }
      await this.retryOrFail(
        job.id,
        job.attempts + 1,
        error instanceof HandwritingWorkerException
          ? error.code
          : 'HANDWRITING_PROCESSING_FAILED',
      );
    }
  }

  private async activateCandidate(
    user: User,
    profile: Pick<HandwritingProfile, 'id' | 'name'>,
    preparation: Pick<HandwritingPreparation, 'id' | 'storageKey'>,
    asset: ReturnType<typeof parseHandwritingAsset>,
  ): Promise<void> {
    const checksum = sha256(stableJson(asset));
    await this.prisma.$transaction(async (transaction) => {
      const fresh = await transaction.handwritingPreparation.findFirst({
        where: {
          id: preparation.id,
          ownerId: user.id,
          status: HandwritingPreparationStatus.AWAITING_CONFIRMATION,
          storageKey: preparation.storageKey,
        },
      });
      if (fresh === null)
        throw new ConflictException('Handwriting preview is stale');
      const latest = await transaction.handwritingAsset.findFirst({
        where: { profileId: profile.id },
        orderBy: { version: 'desc' },
      });
      await transaction.handwritingAsset.updateMany({
        where: { profileId: profile.id, status: HandwritingAssetStatus.ACTIVE },
        data: { status: HandwritingAssetStatus.RETIRED },
      });
      const created = await transaction.handwritingAsset.create({
        data: {
          profileId: profile.id,
          version: (latest?.version ?? 0) + 1,
          schemaVersion: asset.schemaVersion,
          status: HandwritingAssetStatus.ACTIVE,
          data: asset as unknown as Prisma.InputJsonValue,
          sha256: checksum,
        },
      });
      await transaction.handwritingProfile.update({
        where: { id: profile.id },
        data: {
          status: HandwritingProfileStatus.ACTIVE,
          formatVersion: asset.schemaVersion,
        },
      });
      await transaction.handwritingPreparation.update({
        where: { id: preparation.id },
        data: {
          status: HandwritingPreparationStatus.COMPLETED,
          storageKey: null,
          completedAt: new Date(),
          lockedAt: null,
          errorCode: null,
          missingGlyphs: [],
        },
      });
      const heldOrders = await transaction.order.findMany({
        where: {
          handwritingProfileId: profile.id,
          productionHoldReason: ProductionHoldReason.HANDWRITING_NOT_READY,
        },
        select: { id: true, status: true },
      });
      await transaction.order.updateMany({
        where: {
          handwritingProfileId: profile.id,
          productionHoldReason: ProductionHoldReason.HANDWRITING_NOT_READY,
          status: OrderStatus.WAITING_FOR_HANDWRITING,
        },
        data: {
          status: OrderStatus.PAID,
          productionHoldReason: null,
          productionHoldAt: null,
          version: { increment: 1 },
        },
      });
      await transaction.order.updateMany({
        where: {
          handwritingProfileId: profile.id,
          productionHoldReason: ProductionHoldReason.HANDWRITING_NOT_READY,
          status: { not: OrderStatus.WAITING_FOR_HANDWRITING },
        },
        data: {
          productionHoldReason: null,
          productionHoldAt: null,
          version: { increment: 1 },
        },
      });
      if (heldOrders.length > 0) {
        await transaction.orderEvent.createMany({
          data: heldOrders.map((order) => ({
            orderId: order.id,
            type: 'HANDWRITING_PRODUCTION_HOLD_RELEASED',
            actorKind: OrderActorKind.USER,
            actorUserId: user.id,
            idempotencyKey: `handwriting-hold:${order.id}:${created.id}:released`,
            metadata: {
              profileId: profile.id,
              handwritingAssetId: created.id,
              assetVersion: created.version,
              assetChecksum: created.sha256,
              previousOrderStatus: order.status,
            },
          })),
          skipDuplicates: true,
        });
        await transaction.outboxMessage.createMany({
          data: heldOrders.map((order) => ({
            eventType: 'order.production-hold-released.v1',
            aggregateType: 'Order',
            aggregateId: order.id,
            idempotencyKey: `production-hold-released:${order.id}:${created.id}`,
            payload: { orderId: order.id, handwritingAssetId: created.id },
          })),
          skipDuplicates: true,
        });
      }
      await transaction.botNotification.upsert({
        where: {
          idempotencyKey: `handwriting-ready:${profile.id}:${created.version}`,
        },
        create: {
          userId: user.id,
          type: 'HANDWRITING_READY',
          idempotencyKey: `handwriting-ready:${profile.id}:${created.version}`,
          payload: { profileId: profile.id, profileName: profile.name },
        },
        update: {},
      });
    });
  }

  private async saveCorrectionResult(
    job: ProcessingJob,
    report: HandwritingQualityReport,
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      await transaction.handwritingPreparation.update({
        where: { id: job.id },
        data: {
          status: HandwritingPreparationStatus.NEEDS_SAMPLES,
          storageKey: null,
          lockedAt: null,
          errorCode: 'GLYPH_CORRECTION_REQUIRED',
          missingGlyphs: report.missingGlyphs,
          preview: report as unknown as Prisma.InputJsonValue,
        },
      });
      await transaction.handwritingProfile.update({
        where: { id: job.profileId },
        data: { previewStorageKey: null },
      });
      await transaction.botNotification.upsert({
        where: {
          idempotencyKey: `handwriting-correction:${job.id}:${job.attempts + 1}`,
        },
        create: {
          userId: job.ownerId,
          type: 'HANDWRITING_NEEDS_CORRECTION',
          idempotencyKey: `handwriting-correction:${job.id}:${job.attempts + 1}`,
          payload: {
            profileId: job.profileId,
            profileName: job.profile.name,
            problems: report.problems.slice(0, 20),
            missingGlyphs: report.missingGlyphs.slice(0, 40),
          } as unknown as Prisma.InputJsonValue,
        },
        update: {},
      });
    });
    if (job.profile.previewStorageKey !== null) {
      await this.storage
        .delete(job.profile.previewStorageKey)
        .catch(() => undefined);
    }
  }

  private async savePreviewResult(
    job: ProcessingJob,
    asset: ReturnType<typeof parseHandwritingAsset>,
    previewBody: Buffer,
    report: HandwritingQualityReport,
  ): Promise<void> {
    const assetBody = Buffer.from(stableJson(asset), 'utf8');
    if (assetBody.length > MAX_ASSET_SIZE)
      throw new Error('GENERATED_ASSET_TOO_LARGE');
    const candidateKey = `handwriting/${job.ownerId}/${job.profileId}/generated/${randomUUID()}.sff.json`;
    const previewKey = `handwriting/${job.ownerId}/${job.profileId}/preview/${randomUUID()}.png`;
    await this.storage.put(
      Readable.from(assetBody),
      candidateKey,
      'application/json',
      assetBody.length,
    );
    try {
      await this.storage.put(
        Readable.from(previewBody),
        previewKey,
        'image/png',
        previewBody.length,
      );
      await this.prisma.$transaction(async (transaction) => {
        await transaction.handwritingProfile.update({
          where: { id: job.profileId },
          data: { previewStorageKey: previewKey },
        });
        await transaction.handwritingPreparation.update({
          where: { id: job.id },
          data: {
            status: HandwritingPreparationStatus.AWAITING_CONFIRMATION,
            storageKey: candidateKey,
            lockedAt: null,
            errorCode: null,
            missingGlyphs: [],
            preview: report as unknown as Prisma.InputJsonValue,
          },
        });
        await transaction.botNotification.upsert({
          where: {
            idempotencyKey: `handwriting-preview:${job.id}:${job.attempts + 1}`,
          },
          create: {
            userId: job.ownerId,
            type: 'HANDWRITING_PREVIEW_READY',
            idempotencyKey: `handwriting-preview:${job.id}:${job.attempts + 1}`,
            payload: {
              profileId: job.profileId,
              profileName: job.profile.name,
            },
          },
          update: {},
        });
      });
    } catch (error) {
      await Promise.allSettled([
        this.storage.delete(candidateKey),
        this.storage.delete(previewKey),
      ]);
      throw error;
    }
    if (job.profile.previewStorageKey !== null) {
      await this.storage
        .delete(job.profile.previewStorageKey)
        .catch(() => undefined);
    }
  }

  private async retryOrFail(
    preparationId: string,
    attempts: number,
    errorCode: string,
  ): Promise<void> {
    await this.prisma.handwritingPreparation.update({
      where: { id: preparationId },
      data: {
        status:
          attempts >= 5
            ? HandwritingPreparationStatus.FAILED
            : HandwritingPreparationStatus.PENDING,
        lockedAt: null,
        errorCode,
        availableAt: new Date(
          Date.now() + Math.min(attempts * 60_000, 300_000),
        ),
      },
    });
  }

  private async readLimited(
    stream: Readable,
    expectedSize: number,
    maximumSize: number,
  ): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Uint8Array);
      received += buffer.length;
      if (received > expectedSize || received > maximumSize) {
        throw new BadRequestException('File exceeds the size limit');
      }
      chunks.push(buffer);
    }
    if (received !== expectedSize || received === 0) {
      throw new BadRequestException('File size does not match metadata');
    }
    return Buffer.concat(chunks);
  }
}
