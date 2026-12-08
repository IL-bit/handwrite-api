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
  WritingStyle,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import {
  invalidateOrderCapacity,
  invalidateOrderPricing,
} from '../orders/order-invalidation.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import { parseHandwritingAsset } from '../compiler/handwriting/handwriting-engine.js';
import { requiredHandwritingCharacters } from '../compiler/handwriting/prototype-handwriting.asset.js';
import {
  CustomHandwritingService,
  type IncomingHandwritingSamples,
} from '../catalog/custom-handwriting.service.js';
import { FontSourceAdapter } from '../catalog/font-source.adapter.js';
import { CUSTOM_HANDWRITING_PRICING_KEY } from '../catalog/system-handwriting.js';
import {
  HandwritingProcessingEngine,
  type HandwritingQualityProblem,
  type HandwritingQualityReport,
  HandwritingWorkerException,
} from './handwriting-processing.engine.js';
import {
  assertHandwritingPreparationTransition,
  canTransitionHandwritingPreparation,
  HANDWRITING_UPLOAD_STATUSES,
} from './handwriting-preparation-state.js';

/**
 * HW-SFF-7.1 blanks by the style the client picks: «печатный» (6 pages) and
 * «пропись» (7 pages), each ending with a page of words written as in a
 * notebook. Mirrors STYLE_VERSIONS of handwriting-engine/template_spec.py.
 */
export type HandwritingTemplateStyle = 'print' | 'cursive';
const TEMPLATE_VERSION = 'HW-SFF-7.1';
const TEMPLATE_VERSIONS: Readonly<Record<HandwritingTemplateStyle, string>> = {
  print: TEMPLATE_VERSION,
  cursive: 'HW-SFF-7.1-C',
};
/**
 * Version of an uploaded PDF until the worker reads its page QR. A 6-page
 * HW-SFF-7.0-C blank downloaded earlier is told from 7.1 by that QR.
 */
const VERSIONS_BY_PAGE_COUNT: ReadonlyMap<number, string> = new Map([
  [5, 'HW-SFF-7.0'],
  [6, TEMPLATE_VERSION],
  [7, TEMPLATE_VERSIONS.cursive],
  [11, 'HW-SFF-6.0'],
]);
const MAX_PDF_PAGES = 20;
const MAX_ASSET_SIZE = 2_000_000;
const PDF_MIME_TYPES = new Set(['application/pdf', 'application/octet-stream']);
const MAX_JOB_ATTEMPTS = 5;
const CORRECTABLE_WORKER_ERRORS = new Set([
  'INVALID_PDF_SIZE',
  'INVALID_PDF',
  'PAGE_COUNT_MISMATCH',
  'TEMPLATE_REFERENCE_MISMATCH',
  'TEMPLATE_QR_UNREADABLE',
  'TEMPLATE_VERSION_MISMATCH',
  'TEMPLATE_PAGE_ORDER',
  'MARKERS_NOT_FOUND',
]);

/** Why the client's handwriting cannot be deleted right now. */
export const HANDWRITING_DELETE_IN_ORDER = 'HANDWRITING_DELETE_IN_ORDER';
export const HANDWRITING_DELETE_PROCESSING = 'HANDWRITING_DELETE_PROCESSING';
/** Orders that no longer need their handwriting. */
const CLOSED_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.COMPLETED,
  OrderStatus.EXPIRED,
  OrderStatus.CANCELLED,
];
/** Orders in which the client may still choose another handwriting. */
const DRAFT_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.CREATED,
  OrderStatus.CONFIGURING,
];

type TransactionClient = Prisma.TransactionClient;

export interface AcceptedHandwritingSamples {
  pageCount: number;
  templateVersion: string;
  status: HandwritingPreparationStatus;
}

type ProcessingJob = HandwritingPreparation & { profile: HandwritingProfile };

/** `templateVersion` of the worker quality report stored in `preview`. */
function reportTemplateVersion(preview: unknown): string | null {
  if (typeof preview !== 'object' || preview === null) return null;
  const version = (preview as { templateVersion?: unknown }).templateVersion;
  return typeof version === 'string' ? version : null;
}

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
  private readonly maxPaidRetries: number;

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
    this.maxPaidRetries =
      config?.get('HANDWRITING_MAX_PAID_RETRIES', { infer: true }) ?? 3;
  }

  onApplicationBootstrap(): void {
    if (!this.engineEnabled) return;
    const tick = async () => {
      await this.precheckNext().catch(() => undefined);
      await this.processNext().catch(() => undefined);
    };
    this.workerTimer = setInterval(() => void tick(), 5_000);
    this.workerTimer.unref();
    void tick();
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

  /**
   * The client deletes their own handwriting. The row stays for finished
   * orders and their compilations, but it is hidden everywhere and the
   * uploaded samples are erased from storage. Unpaid drafts that chose this
   * handwriting lose the choice; an order being paid or produced forbids it.
   */
  async deleteOwn(user: User, profileId: string): Promise<void> {
    const profile = await this.getOwn(user, profileId);
    const keys = await this.prisma.$transaction(
      async (transaction) => {
        const preparation = await transaction.handwritingPreparation.findUnique(
          {
            where: { profileId: profile.id },
            include: { sourceFiles: { where: { deletedAt: null } } },
          },
        );
        // The worker would write its result into a deleted profile.
        if (preparation?.status === HandwritingPreparationStatus.PROCESSING) {
          throw new ConflictException(HANDWRITING_DELETE_PROCESSING);
        }
        const orders = await transaction.order.findMany({
          where: {
            handwritingProfileId: profile.id,
            status: { notIn: [...CLOSED_ORDER_STATUSES] },
          },
          select: {
            id: true,
            status: true,
            version: true,
            invoices: { where: { status: 'ISSUED' }, select: { id: true } },
          },
        });
        if (
          orders.some(
            (order) =>
              !DRAFT_ORDER_STATUSES.includes(order.status) ||
              order.invoices.length > 0,
          )
        ) {
          throw new ConflictException(HANDWRITING_DELETE_IN_ORDER);
        }
        const deletedAt = new Date();
        for (const order of orders) {
          const detached = await transaction.order.updateMany({
            where: { id: order.id, version: order.version },
            data: {
              handwritingProfileId: null,
              writingStyle: WritingStyle.PRINT,
              productionHoldReason: null,
              productionHoldAt: null,
              status: OrderStatus.CONFIGURING,
              version: { increment: 1 },
            },
          });
          if (detached.count !== 1) {
            throw new ConflictException('Order was changed');
          }
          await invalidateOrderPricing(transaction, order.id);
          await invalidateOrderCapacity(transaction, order.id);
        }
        const deleted = await transaction.handwritingProfile.updateMany({
          where: { id: profile.id, ownerId: user.id, deletedAt: null },
          data: {
            status: HandwritingProfileStatus.INACTIVE,
            previewStorageKey: null,
            deletedAt,
          },
        });
        if (deleted.count !== 1) {
          throw new ConflictException('Handwriting was changed');
        }
        if (preparation !== null) {
          const closed = await transaction.handwritingPreparation.updateMany({
            where: { id: preparation.id, status: preparation.status },
            data: {
              ...(canTransitionHandwritingPreparation(
                preparation.status,
                HandwritingPreparationStatus.CANCELLED,
              )
                ? { status: HandwritingPreparationStatus.CANCELLED }
                : {}),
              storageKey: null,
              lockedAt: null,
            },
          });
          if (closed.count !== 1) {
            throw new ConflictException(HANDWRITING_DELETE_PROCESSING);
          }
          await transaction.handwritingSourceFile.updateMany({
            where: { preparationId: preparation.id, deletedAt: null },
            data: { deletedAt },
          });
        }
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: user.id,
            action: 'HANDWRITING_DELETED',
            entityType: 'HandwritingProfile',
            entityId: profile.id,
            metadata: {
              detachedOrderIds: orders.map(({ id }) => id),
              previousStatus: profile.status,
              preparationStatus: preparation?.status ?? null,
              paid: preparation?.paidAt != null,
            },
          },
        });
        return [
          profile.previewStorageKey,
          preparation?.storageKey ?? null,
          ...(preparation?.sourceFiles ?? []).map(
            ({ storageKey }) => storageKey,
          ),
        ];
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    const unique = new Set(keys.filter((key): key is string => key !== null));
    await Promise.allSettled(
      [...unique].map((key) => this.storage.delete(key)),
    );
  }

  getForAdmin(admin: User, profileId: string) {
    return this.legacy.getForAdmin(admin, profileId);
  }

  downloadSource(admin: User, profileId: string, kind: HandwritingSourceKind) {
    return this.legacy.downloadSource(admin, profileId, kind);
  }

  async acceptTtf(
    admin: User,
    profileId: string,
    input: IncomingHandwritingSamples,
  ) {
    await this.assertSetupPaid(admin, profileId);
    return this.legacy.acceptTtf(admin, profileId, input);
  }

  async acceptEngineeringAsset(
    admin: User,
    profileId: string,
    input: IncomingHandwritingSamples,
  ) {
    await this.assertSetupPaid(admin, profileId);
    return this.legacy.acceptEngineeringAsset(admin, profileId, input);
  }

  /** Active SFF v1 JSON asset of a custom profile, for the admin card. */
  async downloadActiveAsset(
    admin: User,
    profileId: string,
  ): Promise<{ body: Readable; filename: string }> {
    const profile = await this.getForAdmin(admin, profileId);
    const asset = await this.prisma.handwritingAsset.findFirst({
      where: { profileId: profile.id, status: HandwritingAssetStatus.ACTIVE },
      orderBy: { version: 'desc' },
    });
    if (asset === null) {
      throw new ConflictException('Handwriting asset is not active');
    }
    return {
      body: Readable.from(Buffer.from(stableJson(asset.data), 'utf8')),
      filename: `handwriting-${profile.id}-v${asset.version}.sff.json`,
    };
  }

  /**
   * Published setup price (personal or CUSTOM_DEFAULT) in KGS, or null when
   * custom handwriting cannot be sold right now.
   */
  /**
   * The personal template and the precheck are produced by the Python
   * engine: without it a new font cannot be started at all.
   */
  engineAvailable(): boolean {
    return this.engineEnabled;
  }

  async setupPrice(profileId?: string): Promise<string | null> {
    const configuration =
      await this.prisma.pricingConfigurationVersion.findFirst({
        where: { status: 'PUBLISHED' },
        orderBy: { version: 'desc' },
        select: { rules: true },
      });
    const rules = configuration?.rules;
    const prices =
      typeof rules === 'object' && rules !== null && !Array.isArray(rules)
        ? (rules as Record<string, unknown>).customHandwritingSetupPrices
        : undefined;
    if (typeof prices !== 'object' || prices === null || Array.isArray(prices))
      return null;
    const values = prices as Record<string, unknown>;
    const price =
      (profileId === undefined ? undefined : values[profileId]) ??
      values[CUSTOM_HANDWRITING_PRICING_KEY];
    return typeof price === 'string' ? price : null;
  }

  /**
   * Step 2 of the wizard: the personal template is sent to the client and the
   * moment is recorded — a PDF cannot be uploaded before that.
   */
  async sendTemplate(
    user: User,
    profileId: string,
    style: HandwritingTemplateStyle = 'print',
  ): Promise<{
    body: Buffer;
    version: string;
    checksum: string;
    profileName: string;
  }> {
    const profile = await this.getOwn(user, profileId);
    if (profile.preparation === null) {
      throw new ConflictException('Handwriting preparation is missing');
    }
    const preparationId = profile.preparation.id;
    const artifact = await this.templateArtifact(profile.id, style);
    await this.prisma.$transaction(async (transaction) => {
      await transaction.handwritingPreparation.update({
        where: { id: preparationId },
        data: { templateSentAt: new Date() },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: user.id,
          action: 'HANDWRITING_TEMPLATE_SENT',
          entityType: 'HandwritingProfile',
          entityId: profile.id,
          metadata: {
            templateVersion: artifact.version,
            style,
            checksum: artifact.checksum,
          },
        },
      });
    });
    return { ...artifact, profileName: profile.name };
  }

  async template(
    profileId: string,
    style: HandwritingTemplateStyle = 'print',
  ): Promise<Buffer> {
    return (await this.templateArtifact(profileId, style)).body;
  }

  async templateArtifact(
    profileId: string,
    style: HandwritingTemplateStyle = 'print',
  ): Promise<{ body: Buffer; version: string; checksum: string }> {
    const version = TEMPLATE_VERSIONS[style];
    const key = `${HandwritingProcessingEngine.reference(profileId)}:${style}`;
    const cached = this.templateCache.get(key);
    if (cached !== undefined) return { ...cached, version };
    const body = await this.processingEngine.generateTemplate(profileId, style);
    const checksum = createHash('sha256').update(body).digest('hex');
    this.templateCache.set(key, { body, checksum });
    return { body, version, checksum };
  }

  async acceptSamples(
    user: User,
    profileId: string,
    input: IncomingHandwritingSamples,
  ): Promise<AcceptedHandwritingSamples> {
    const profile = await this.getOwn(user, profileId);
    const preparation = profile.preparation;
    if (
      preparation === null ||
      !HANDWRITING_UPLOAD_STATUSES.includes(preparation.status)
    ) {
      throw new ConflictException('Handwriting samples cannot be replaced now');
    }
    if (preparation.templateSentAt === null) {
      throw new ConflictException('HANDWRITING_TEMPLATE_NOT_SENT');
    }
    if (
      preparation.paidAt === null &&
      (await this.setupPrice(profile.id)) === null
    ) {
      throw new ConflictException('HANDWRITING_SETUP_PRICE_UNAVAILABLE');
    }
    // The precheck runs in the background worker; with the engine disabled it
    // is skipped (fail-open), while generation itself stays fail-closed.
    const nextStatus = this.engineEnabled
      ? HandwritingPreparationStatus.PRECHECKING
      : preparation.paidAt === null
        ? HandwritingPreparationStatus.AWAITING_PAYMENT
        : HandwritingPreparationStatus.PENDING;
    assertHandwritingPreparationTransition(preparation.status, nextStatus);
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
    // the worker reads the exact version from the page QR later
    const templateVersion =
      VERSIONS_BY_PAGE_COUNT.get(pageCount) ?? TEMPLATE_VERSION;
    const storageKey = `handwriting/${user.id}/${profile.id}/client-pdf/${randomUUID()}.pdf`;
    const bodyChecksum = createHash('sha256').update(body).digest('hex');
    const previous = await this.prisma.handwritingSourceFile.findFirst({
      where: {
        preparationId: preparation.id,
        kind: HandwritingSourceKind.CLIENT_PDF,
      },
      orderBy: { version: 'desc' },
      select: { sha256: true },
    });
    // The same PDF again after a correction request: recognition may have
    // been improved since, so it is checked again. It is not a new upload
    // and does not use up a free paid retry.
    const resubmission =
      previous?.sha256 === bodyChecksum &&
      preparation.status === HandwritingPreparationStatus.NEEDS_SAMPLES;
    if (
      !resubmission &&
      preparation.paidAt !== null &&
      (await this.paidUploadCount(this.prisma, preparation)) >=
        this.maxPaidRetries
    ) {
      throw new ConflictException('HANDWRITING_PAID_RETRIES_EXHAUSTED');
    }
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
        if (latest?.sha256 === bodyChecksum && !resubmission) {
          throw new ConflictException(
            'This PDF has already been submitted for processing',
          );
        }
        if (!resubmission) {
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
              templateVersion,
              uploadedByUserId: user.id,
            },
          });
        }
        await transaction.handwritingPreparation.update({
          where: { id: preparation.id },
          data: {
            status: nextStatus,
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
    return { pageCount, templateVersion, status: nextStatus };
  }

  /**
   * Background precheck of an uploaded PDF (QR, markers, pages). Passing it
   * moves the preparation to AWAITING_PAYMENT, or straight to PENDING when
   * the setup has already been paid (free re-upload).
   */
  async precheckNext(): Promise<void> {
    const staleBefore = new Date(Date.now() - 10 * 60 * 1_000);
    const job = await this.prisma.handwritingPreparation.findFirst({
      where: {
        status: HandwritingPreparationStatus.PRECHECKING,
        storageKey: { not: null },
        availableAt: { lte: new Date() },
        OR: [{ lockedAt: null }, { lockedAt: { lt: staleBefore } }],
      },
      orderBy: { updatedAt: 'asc' },
      include: { profile: true },
    });
    if (job === null || job.storageKey === null) return;
    const claimed = await this.prisma.handwritingPreparation.updateMany({
      where: {
        id: job.id,
        status: HandwritingPreparationStatus.PRECHECKING,
        storageKey: job.storageKey,
        attempts: job.attempts,
        OR: [{ lockedAt: null }, { lockedAt: { lt: staleBefore } }],
      },
      data: { lockedAt: new Date(), attempts: { increment: 1 } },
    });
    if (claimed.count !== 1) return;
    try {
      const result = await this.processingEngine.precheck(
        job.storageKey,
        job.profileId,
      );
      if (result.status === 'OK') {
        await this.savePrecheckPassed(job, result.report);
      } else {
        await this.savePrecheckCorrection(job, result.report.problems);
      }
    } catch (error) {
      if (
        error instanceof HandwritingWorkerException &&
        CORRECTABLE_WORKER_ERRORS.has(error.code)
      ) {
        await this.savePrecheckCorrection(job, [
          { page: null, character: null, code: error.code },
        ]);
        return;
      }
      const attempts = job.attempts + 1;
      await this.prisma.handwritingPreparation.updateMany({
        where: {
          id: job.id,
          status: HandwritingPreparationStatus.PRECHECKING,
          storageKey: job.storageKey,
        },
        data: {
          status:
            attempts >= MAX_JOB_ATTEMPTS
              ? HandwritingPreparationStatus.FAILED
              : HandwritingPreparationStatus.PRECHECKING,
          lockedAt: null,
          errorCode:
            error instanceof HandwritingWorkerException
              ? error.code
              : 'HANDWRITING_PRECHECK_FAILED',
          availableAt: new Date(
            Date.now() + Math.min(attempts * 60_000, 300_000),
          ),
        },
      });
    }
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
      // The worker report (kept in `preview`) names the version it read from
      // the filled pages: a template downloaded before HW-SFF-5.0 has no
      // cells for the code symbols.
      [
        ...requiredHandwritingCharacters(
          reportTemplateVersion(preparation.preview),
        ),
      ].some((item) => !present.has(item))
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
        // Hard payment gate: no confirmed setup payment — no SFF generation,
        // even if PENDING was set by hand.
        paidAt: { not: null },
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
    if (job === null || job.storageKey === null || job.paidAt === null) return;
    const claimed = await this.prisma.handwritingPreparation.updateMany({
      where: {
        id: job.id,
        attempts: job.attempts,
        storageKey: job.storageKey,
        paidAt: { not: null },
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
      if (
        error instanceof HandwritingWorkerException &&
        CORRECTABLE_WORKER_ERRORS.has(error.code)
      ) {
        await this.prisma.$transaction(async (transaction) => {
          const status = await this.correctionStatus(transaction, job);
          await transaction.handwritingPreparation.update({
            where: { id: job.id },
            data: {
              status,
              storageKey: null,
              lockedAt: null,
              errorCode: error.code,
              preview: error.details as Prisma.InputJsonValue,
            },
          });
          if (status === HandwritingPreparationStatus.FAILED) {
            await this.notifyAdminSetupFailed(transaction, job, error.code);
          }
        });
        return;
      }
      await this.retryOrFail(
        job,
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
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: user.id,
          action: 'HANDWRITING_ASSET_ACTIVATED',
          entityType: 'HandwritingProfile',
          entityId: profile.id,
          metadata: {
            handwritingAssetId: created.id,
            assetVersion: created.version,
            assetChecksum: created.sha256,
          },
        },
      });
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
      const status = await this.correctionStatus(transaction, job);
      if (status === HandwritingPreparationStatus.FAILED) {
        await this.notifyAdminSetupFailed(
          transaction,
          job,
          'GLYPH_CORRECTION_REQUIRED',
        );
      }
      await transaction.handwritingPreparation.update({
        where: { id: job.id },
        data: {
          status,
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
          idempotencyKey: `handwriting-correction:${this.uploadKey(job)}:${job.attempts + 1}`,
        },
        create: {
          userId: job.ownerId,
          type: 'HANDWRITING_NEEDS_CORRECTION',
          idempotencyKey: `handwriting-correction:${this.uploadKey(job)}:${job.attempts + 1}`,
          payload: {
            profileId: job.profileId,
            profileName: job.profile.name,
            problems: report.problems.slice(0, 20),
            missingGlyphs: report.missingGlyphs.slice(0, 40),
            retriesExhausted: status === HandwritingPreparationStatus.FAILED,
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
            idempotencyKey: `handwriting-preview:${this.uploadKey(job)}:${job.attempts + 1}`,
          },
          create: {
            userId: job.ownerId,
            type: 'HANDWRITING_PREVIEW_READY',
            idempotencyKey: `handwriting-preview:${this.uploadKey(job)}:${job.attempts + 1}`,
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
    job: ProcessingJob,
    attempts: number,
    errorCode: string,
  ): Promise<void> {
    const failed = attempts >= MAX_JOB_ATTEMPTS;
    await this.prisma.$transaction(async (transaction) => {
      await transaction.handwritingPreparation.update({
        where: { id: job.id },
        data: {
          status: failed
            ? HandwritingPreparationStatus.FAILED
            : HandwritingPreparationStatus.PENDING,
          lockedAt: null,
          errorCode,
          availableAt: new Date(
            Date.now() + Math.min(attempts * 60_000, 300_000),
          ),
        },
      });
      if (failed) {
        await this.notifyAdminSetupFailed(transaction, job, errorCode);
      }
    });
  }

  private async savePrecheckPassed(
    job: ProcessingJob,
    report: unknown,
  ): Promise<void> {
    const setupPriceKgs = await this.setupPrice(job.profileId);
    await this.prisma.$transaction(async (transaction) => {
      const fresh = await transaction.handwritingPreparation.findUnique({
        where: { id: job.id },
        select: { paidAt: true },
      });
      const paid = fresh?.paidAt != null;
      const status = paid
        ? HandwritingPreparationStatus.PENDING
        : HandwritingPreparationStatus.AWAITING_PAYMENT;
      const moved = await transaction.handwritingPreparation.updateMany({
        where: {
          id: job.id,
          status: HandwritingPreparationStatus.PRECHECKING,
          storageKey: job.storageKey,
        },
        data: {
          status,
          lockedAt: null,
          attempts: 0,
          availableAt: new Date(),
          errorCode: null,
          missingGlyphs: [],
          preview: { stage: 'PRECHECK', report } as Prisma.InputJsonValue,
        },
      });
      if (moved.count !== 1) return;
      const key = this.uploadKey(job);
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: job.ownerId,
          action: 'HANDWRITING_PRECHECK_PASSED',
          entityType: 'HandwritingProfile',
          entityId: job.profileId,
          metadata: { preparationId: job.id, nextStatus: status },
        },
      });
      await transaction.botNotification.upsert({
        where: { idempotencyKey: `handwriting-precheck-passed:${key}` },
        create: {
          userId: job.ownerId,
          type: 'HANDWRITING_PRECHECK_PASSED',
          idempotencyKey: `handwriting-precheck-passed:${key}`,
          payload: {
            profileId: job.profileId,
            profileName: job.profile.name,
            setupPaid: paid,
            setupPriceKgs,
          },
        },
        update: {},
      });
    });
  }

  private async savePrecheckCorrection(
    job: ProcessingJob,
    problems: HandwritingQualityProblem[],
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const status = await this.correctionStatus(transaction, job);
      const moved = await transaction.handwritingPreparation.updateMany({
        where: {
          id: job.id,
          status: HandwritingPreparationStatus.PRECHECKING,
          storageKey: job.storageKey,
        },
        data: {
          status,
          storageKey: null,
          lockedAt: null,
          errorCode: 'TEMPLATE_PRECHECK_FAILED',
          preview: {
            stage: 'PRECHECK',
            problems: problems.slice(0, 40),
          } as unknown as Prisma.InputJsonValue,
        },
      });
      if (moved.count !== 1) return;
      if (status === HandwritingPreparationStatus.FAILED) {
        await this.notifyAdminSetupFailed(
          transaction,
          job,
          'TEMPLATE_PRECHECK_FAILED',
        );
      }
      const key = this.uploadKey(job);
      await transaction.botNotification.upsert({
        where: { idempotencyKey: `handwriting-precheck-correction:${key}` },
        create: {
          userId: job.ownerId,
          type: 'HANDWRITING_NEEDS_CORRECTION',
          idempotencyKey: `handwriting-precheck-correction:${key}`,
          payload: {
            stage: 'PRECHECK',
            profileId: job.profileId,
            profileName: job.profile.name,
            problems: problems.slice(0, 20),
            missingGlyphs: [],
            retriesExhausted: status === HandwritingPreparationStatus.FAILED,
          } as unknown as Prisma.InputJsonValue,
        },
        update: {},
      });
    });
  }

  /**
   * Corrections after payment are free up to HANDWRITING_MAX_PAID_RETRIES
   * re-uploads; once they are used up the preparation fails and goes to the
   * administrator instead of asking the client for yet another PDF.
   */
  private async correctionStatus(
    transaction: TransactionClient,
    job: Pick<HandwritingPreparation, 'id' | 'paidAt'>,
  ): Promise<HandwritingPreparationStatus> {
    if (job.paidAt === null) return HandwritingPreparationStatus.NEEDS_SAMPLES;
    return (await this.paidUploadCount(transaction, job)) >= this.maxPaidRetries
      ? HandwritingPreparationStatus.FAILED
      : HandwritingPreparationStatus.NEEDS_SAMPLES;
  }

  /** Client PDF uploads made after the setup payment (= paid retries). */
  private paidUploadCount(
    client: Pick<TransactionClient, 'handwritingSourceFile'>,
    preparation: Pick<HandwritingPreparation, 'id' | 'paidAt'>,
  ): Promise<number> {
    if (preparation.paidAt === null) return Promise.resolve(0);
    return client.handwritingSourceFile.count({
      where: {
        preparationId: preparation.id,
        kind: HandwritingSourceKind.CLIENT_PDF,
        createdAt: { gt: preparation.paidAt },
      },
    });
  }

  private async notifyAdminSetupFailed(
    transaction: TransactionClient,
    job: ProcessingJob,
    errorCode: string,
  ): Promise<void> {
    if (job.paidAt === null) return;
    const admin = await transaction.user.findFirst({
      where: { role: 'ADMIN', isBlocked: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (admin === null) return;
    const idempotencyKey = `handwriting-setup-failed:${this.uploadKey(job)}`;
    await transaction.botNotification.upsert({
      where: { idempotencyKey },
      create: {
        userId: admin.id,
        type: 'HANDWRITING_SETUP_FAILED',
        idempotencyKey,
        payload: {
          profileId: job.profileId,
          profileName: job.profile.name,
          ownerId: job.ownerId,
          errorCode,
        },
      },
      update: {},
    });
  }

  private uploadKey(job: Pick<HandwritingPreparation, 'id' | 'storageKey'>) {
    return createHash('sha256')
      .update(`${job.id}:${job.storageKey ?? ''}`)
      .digest('hex')
      .slice(0, 32);
  }

  private async assertSetupPaid(admin: User, profileId: string): Promise<void> {
    const profile = await this.getForAdmin(admin, profileId);
    if (profile.preparation?.paidAt == null) {
      throw new ConflictException('Handwriting setup is not paid');
    }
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
