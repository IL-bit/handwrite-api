import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingPreparationStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  HandwritingSourceKind,
  OrderStatus,
  ProductionHoldReason,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import { parseHandwritingAsset } from '../compiler/handwriting/handwriting-engine.js';
import { BASE_HANDWRITING_CHARACTERS } from '../compiler/handwriting/prototype-handwriting.asset.js';
import { CatalogReadinessService } from './catalog-readiness.service.js';
import { FontSourceAdapter } from './font-source.adapter.js';

const MAX_SAMPLE_SIZE = 2_000_000;
const MAX_PDF_SIZE = 20_000_000;
const MAX_TTF_SIZE = 10_000_000;
const MAX_PDF_PAGES = 20;
const TEMPLATE_VERSION = 'HW-FONT-2.0';
const MAX_PROFILES_PER_USER = 5;
const MAX_CREATIONS_PER_DAY = 3;
const MAX_GLYPHS = 512;
const MAX_STROKES = 8_000;
const MAX_POINTS = 100_000;
const JSON_MIME_TYPES = new Set([
  'application/json',
  'application/octet-stream',
]);
const PDF_MIME_TYPES = new Set(['application/pdf', 'application/octet-stream']);
const TTF_MIME_TYPES = new Set([
  'font/ttf',
  'application/x-font-ttf',
  'application/font-sfnt',
  'application/octet-stream',
]);

export interface IncomingHandwritingSamples {
  originalName: string;
  declaredMimeType: string;
  declaredSize: number;
  stream: Readable;
}

export interface HandwritingSamplePreview {
  glyphCount: number;
  strokeCount: number;
  pointCount: number;
}

export interface AcceptedHandwritingPdf {
  pageCount: number;
  templateVersion: string;
}

@Injectable()
export class CustomHandwritingService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private workerTimer?: NodeJS.Timeout;
  private readonly templateCache = new Map<
    string,
    { body: Buffer; checksum: string }
  >();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Optional() private readonly fontSource?: FontSourceAdapter,
    @Optional() private readonly readiness?: CatalogReadinessService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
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

  async create(user: User, name: string) {
    this.assertUsableUser(user);
    const normalizedName = this.name(name);
    const since = new Date(Date.now() - 24 * 60 * 60 * 1_000);
    const [profileCount, recentCount] = await Promise.all([
      this.prisma.handwritingProfile.count({
        where: {
          ownerId: user.id,
          type: HandwritingProfileType.CUSTOM,
          status: {
            in: [
              HandwritingProfileStatus.DRAFT,
              HandwritingProfileStatus.ACTIVE,
            ],
          },
        },
      }),
      this.prisma.handwritingProfile.count({
        where: {
          ownerId: user.id,
          type: HandwritingProfileType.CUSTOM,
          createdAt: { gte: since },
        },
      }),
    ]);
    if (profileCount >= MAX_PROFILES_PER_USER) {
      throw new ConflictException('Custom handwriting profile limit reached');
    }
    if (recentCount >= MAX_CREATIONS_PER_DAY) {
      throw new ConflictException(
        'Custom handwriting creation rate limit reached',
      );
    }
    return this.prisma.$transaction(async (transaction) => {
      const profile = await transaction.handwritingProfile.create({
        data: {
          ownerId: user.id,
          type: HandwritingProfileType.CUSTOM,
          name: normalizedName,
          status: HandwritingProfileStatus.DRAFT,
          formatVersion: 1,
        },
      });
      await transaction.handwritingPreparation.create({
        data: { profileId: profile.id, ownerId: user.id },
      });
      return profile;
    });
  }

  listOwn(user: User) {
    this.assertUsableUser(user);
    return this.prisma.handwritingProfile.findMany({
      where: {
        ownerId: user.id,
        type: HandwritingProfileType.CUSTOM,
        deletedAt: null,
      },
      include: {
        preparation: true,
        assets: { where: { status: HandwritingAssetStatus.ACTIVE }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getOwn(user: User, profileId: string) {
    this.assertUsableUser(user);
    const profile = await this.prisma.handwritingProfile.findFirst({
      where: {
        id: profileId,
        ownerId: user.id,
        type: HandwritingProfileType.CUSTOM,
        deletedAt: null,
      },
      include: {
        preparation: true,
        assets: { where: { status: HandwritingAssetStatus.ACTIVE }, take: 1 },
      },
    });
    if (profile === null)
      throw new NotFoundException('Custom handwriting not found');
    return profile;
  }

  async acceptSamples(
    user: User,
    profileId: string,
    input: IncomingHandwritingSamples,
  ): Promise<AcceptedHandwritingPdf> {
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
    if (extname(input.originalName).toLowerCase() !== '.pdf') {
      throw new BadRequestException(
        'Only completed PDF templates are supported',
      );
    }
    if (!PDF_MIME_TYPES.has(input.declaredMimeType)) {
      throw new BadRequestException('Unsupported sample MIME type');
    }
    if (
      !Number.isSafeInteger(input.declaredSize) ||
      input.declaredSize <= 0 ||
      input.declaredSize > MAX_PDF_SIZE
    ) {
      throw new BadRequestException('Sample size is not allowed');
    }
    const buffer = await this.readLimited(
      input.stream,
      input.declaredSize,
      MAX_PDF_SIZE,
    );
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new BadRequestException('Invalid PDF signature');
    }
    let pageCount: number;
    try {
      const pdf = await PDFDocument.load(buffer, {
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
    const operator = await this.prisma.user.findFirst({
      where: { role: UserRole.ADMIN, isBlocked: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    await this.storage.put(
      Readable.from(buffer),
      storageKey,
      'application/pdf',
      buffer.length,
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
        const source = await transaction.handwritingSourceFile.create({
          data: {
            preparationId: preparation.id,
            kind: HandwritingSourceKind.CLIENT_PDF,
            version: (latest?.version ?? 0) + 1,
            storageKey,
            sha256: createHash('sha256').update(buffer).digest('hex'),
            sizeBytes: BigInt(buffer.length),
            detectedMimeType: 'application/pdf',
            pageCount,
            templateVersion: TEMPLATE_VERSION,
            uploadedByUserId: user.id,
          },
        });
        await transaction.handwritingPreparation.update({
          where: { id: preparation.id },
          data: {
            status: HandwritingPreparationStatus.AWAITING_OPERATOR_TTF,
            storageKey: null,
            errorCode: null,
            missingGlyphs: [],
            lockedAt: null,
            completedAt: null,
            preview: Prisma.DbNull,
          },
        });
        if (operator !== null) {
          await transaction.botNotification.create({
            data: {
              userId: operator.id,
              type: 'HANDWRITING_PDF_RECEIVED',
              idempotencyKey: `handwriting-operator:${source.id}`,
              payload: {
                profileId: profile.id,
                profileName: profile.name,
                sourceId: source.id,
                pageCount,
                clientReference: createHash('sha256')
                  .update(user.id)
                  .digest('hex')
                  .slice(0, 12)
                  .toUpperCase(),
              },
            },
          });
        }
      });
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
    return { pageCount, templateVersion: TEMPLATE_VERSION };
  }

  async confirm(user: User, profileId: string): Promise<never> {
    await this.getOwn(user, profileId);
    throw new ConflictException('Operator review is required');
  }

  async rename(user: User, profileId: string, name: string) {
    await this.getOwn(user, profileId);
    return this.prisma.handwritingProfile.update({
      where: { id: profileId },
      data: { name: this.name(name) },
    });
  }

  async disable(user: User, profileId: string) {
    const profile = await this.getOwn(user, profileId);
    if (profile.status === HandwritingProfileStatus.INACTIVE) return profile;
    return this.prisma.handwritingProfile.update({
      where: { id: profileId },
      data: { status: HandwritingProfileStatus.INACTIVE },
    });
  }

  async template(profileId: string): Promise<Buffer> {
    return (await this.templateArtifact(profileId)).body;
  }

  async templateArtifact(
    profileId: string,
  ): Promise<{ body: Buffer; version: string; checksum: string }> {
    const reference = profileId.slice(-12).toUpperCase();
    const cached = this.templateCache.get(reference);
    if (
      cached !== undefined &&
      createHash('sha256').update(cached.body).digest('hex') === cached.checksum
    ) {
      return { ...cached, version: TEMPLATE_VERSION };
    }
    const document = await PDFDocument.create();
    const font = await document.embedFont(StandardFonts.Helvetica);
    const bold = await document.embedFont(StandardFonts.HelveticaBold);
    const characters = [...BASE_HANDWRITING_CHARACTERS];
    const cellsPerPage = 30;
    const pageCount = Math.ceil(characters.length / cellsPerPage);
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
      const page = document.addPage([595.28, 841.89]);
      page.drawText('HANDWRITING SAMPLE TEMPLATE', {
        x: 42,
        y: 802,
        size: 14,
        font: bold,
      });
      page.drawText(
        `Version ${TEMPLATE_VERSION}  |  Reference ${reference}  |  Page ${pageIndex + 1}/${pageCount}`,
        { x: 42, y: 784, size: 8, font },
      );
      page.drawText(
        'Print at 100%. Use one dark pen. Write the requested character once inside each box.',
        { x: 42, y: 768, size: 8, font },
      );
      page.drawText(
        'Scan every page upright, with all four corner marks visible, and upload one readable PDF.',
        { x: 42, y: 756, size: 8, font },
      );
      const marginX = 42;
      const top = 735;
      const width = 102;
      const height = 104;
      const gap = 8;
      const pageCharacters = characters.slice(
        pageIndex * cellsPerPage,
        (pageIndex + 1) * cellsPerPage,
      );
      pageCharacters.forEach((character, index) => {
        const column = index % 5;
        const row = Math.floor(index / 5);
        const x = marginX + column * (width + gap);
        const y = top - (row + 1) * (height + gap);
        page.drawRectangle({
          x,
          y,
          width,
          height,
          borderColor: rgb(0.25, 0.25, 0.25),
          borderWidth: 0.8,
        });
        page.drawLine({
          start: { x: x + 6, y: y + 28 },
          end: { x: x + width - 6, y: y + 28 },
          color: rgb(0.75, 0.75, 0.75),
          thickness: 0.5,
        });
        const codePoint = character.codePointAt(0)!;
        const printable = codePoint <= 0xff ? `  ${character}` : '';
        page.drawText(
          `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}${printable}`,
          { x: x + 5, y: y + 7, size: 8, font: bold },
        );
      });
      const mark = 12;
      for (const [x, y] of [
        [24, 24],
        [595.28 - 24 - mark, 24],
        [24, 841.89 - 24 - mark],
        [595.28 - 24 - mark, 841.89 - 24 - mark],
      ] as Array<[number, number]>) {
        page.drawRectangle({
          x,
          y,
          width: mark,
          height: mark,
          color: rgb(0, 0, 0),
        });
      }
    }
    document.setTitle(`HandWrite ${TEMPLATE_VERSION} ${reference}`);
    document.setSubject('Private handwriting sample template');
    document.setProducer('HandWrite');
    document.setCreator('HandWrite');
    const body = Buffer.from(await document.save({ useObjectStreams: false }));
    const checksum = createHash('sha256').update(body).digest('hex');
    this.templateCache.set(reference, { body, checksum });
    return { body, version: TEMPLATE_VERSION, checksum };
  }

  async getForAdmin(admin: User, profileId: string) {
    this.assertAdmin(admin);
    const profile = await this.prisma.handwritingProfile.findFirst({
      where: {
        id: profileId,
        type: HandwritingProfileType.CUSTOM,
        deletedAt: null,
      },
      include: {
        preparation: {
          include: { sourceFiles: { orderBy: { version: 'desc' } } },
        },
        owner: { select: { id: true } },
      },
    });
    if (profile === null)
      throw new NotFoundException('Custom handwriting not found');
    return profile;
  }

  async downloadSource(
    admin: User,
    profileId: string,
    kind: HandwritingSourceKind,
  ): Promise<{ body: Readable; filename: string }> {
    const profile = await this.getForAdmin(admin, profileId);
    const source = profile.preparation?.sourceFiles.find(
      (item) => item.kind === kind && item.deletedAt === null,
    );
    if (source === undefined)
      throw new NotFoundException('Font source not found');
    const buffer = await this.readLimited(
      await this.storage.openReadStream(source.storageKey),
      Number(source.sizeBytes),
      kind === HandwritingSourceKind.CLIENT_PDF ? MAX_PDF_SIZE : MAX_TTF_SIZE,
    );
    if (createHash('sha256').update(buffer).digest('hex') !== source.sha256) {
      throw new ConflictException('Font source checksum mismatch');
    }
    return {
      body: Readable.from(buffer),
      filename:
        kind === HandwritingSourceKind.CLIENT_PDF
          ? `handwriting-${profile.id}-v${source.version}.pdf`
          : `handwriting-${profile.id}-v${source.version}.ttf`,
    };
  }

  async acceptTtf(
    admin: User,
    profileId: string,
    input: IncomingHandwritingSamples,
  ): Promise<{ version: number; missingGlyphs: string[] }> {
    this.assertAdmin(admin);
    const profile = await this.getForAdmin(admin, profileId);
    const preparation = profile.preparation;
    if (
      preparation === null ||
      !(
        [
          HandwritingPreparationStatus.AWAITING_OPERATOR_TTF,
          HandwritingPreparationStatus.AWAITING_OPERATOR_REVIEW,
        ] as HandwritingPreparationStatus[]
      ).includes(preparation.status)
    ) {
      throw new ConflictException(
        'TTF upload is not expected for this profile',
      );
    }
    if (extname(input.originalName).toLowerCase() !== '.ttf') {
      throw new BadRequestException('Only TTF files are supported');
    }
    if (!TTF_MIME_TYPES.has(input.declaredMimeType)) {
      throw new BadRequestException('Unsupported TTF MIME type');
    }
    if (
      !Number.isSafeInteger(input.declaredSize) ||
      input.declaredSize <= 0 ||
      input.declaredSize > MAX_TTF_SIZE
    ) {
      throw new BadRequestException('TTF size is not allowed');
    }
    const buffer = await this.readLimited(
      input.stream,
      input.declaredSize,
      MAX_TTF_SIZE,
    );
    const validation = (this.fontSource ?? new FontSourceAdapter()).validateTtf(
      buffer,
    );
    const latest = preparation.sourceFiles.find(
      (item) => item.kind === HandwritingSourceKind.OPERATOR_TTF,
    );
    const version = (latest?.version ?? 0) + 1;
    const storageKey = `handwriting/${profile.ownerId}/${profile.id}/operator-ttf/v${version}-${randomUUID()}.ttf`;
    await this.storage.put(
      Readable.from(buffer),
      storageKey,
      'font/ttf',
      buffer.length,
    );
    try {
      await this.prisma.$transaction(async (transaction) => {
        const source = await transaction.handwritingSourceFile.create({
          data: {
            preparationId: preparation.id,
            kind: HandwritingSourceKind.OPERATOR_TTF,
            version,
            storageKey,
            sha256: createHash('sha256').update(buffer).digest('hex'),
            sizeBytes: BigInt(buffer.length),
            detectedMimeType: 'font/ttf',
            uploadedByUserId: admin.id,
          },
        });
        await transaction.handwritingPreparation.update({
          where: { id: preparation.id },
          data: {
            status: HandwritingPreparationStatus.AWAITING_OPERATOR_REVIEW,
            missingGlyphs: validation.missingGlyphs,
            errorCode:
              validation.missingGlyphs.length === 0
                ? 'STROKE_ASSET_REVIEW_REQUIRED'
                : 'TTF_MISSING_REQUIRED_GLYPHS',
            preview: {
              ttfSourceId: source.id,
              tableCount: validation.tableCount,
              glyphCount: validation.glyphCount,
            },
          },
        });
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'UPLOAD_HANDWRITING_TTF',
            entityType: 'HandwritingSourceFile',
            entityId: source.id,
            metadata: {
              profileId: profile.id,
              version,
              missingGlyphCount: validation.missingGlyphs.length,
            },
          },
        });
      });
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
    return { version, missingGlyphs: validation.missingGlyphs };
  }

  async acceptEngineeringAsset(
    admin: User,
    profileId: string,
    input: IncomingHandwritingSamples,
  ): Promise<void> {
    this.assertAdmin(admin);
    const profile = await this.getForAdmin(admin, profileId);
    const preparation = profile.preparation;
    if (
      preparation === null ||
      preparation.status !==
        HandwritingPreparationStatus.AWAITING_OPERATOR_REVIEW
    ) {
      throw new ConflictException('Stroke asset review is not expected');
    }
    if (
      extname(input.originalName).toLowerCase() !== '.json' ||
      !JSON_MIME_TYPES.has(input.declaredMimeType) ||
      input.declaredSize <= 0 ||
      input.declaredSize > MAX_SAMPLE_SIZE
    ) {
      throw new BadRequestException('Invalid engineering asset file');
    }
    const buffer = await this.readLimited(input.stream, input.declaredSize);
    if (buffer.find((byte) => ![9, 10, 13, 32].includes(byte)) !== 0x7b) {
      throw new BadRequestException('Invalid JSON signature');
    }
    let asset: ReturnType<typeof parseHandwritingAsset>;
    try {
      asset = parseHandwritingAsset(
        JSON.parse(buffer.toString('utf8')) as unknown,
      );
    } catch {
      throw new BadRequestException('Invalid handwriting geometry');
    }
    const preview = this.preview(asset);
    const present = new Set(asset.glyphs.map((glyph) => glyph.unicodeSequence));
    const missingGlyphs = [...BASE_HANDWRITING_CHARACTERS].filter(
      (character) => !present.has(character),
    );
    if (missingGlyphs.length > 0) {
      await this.prisma.handwritingPreparation.update({
        where: { id: preparation.id },
        data: {
          missingGlyphs,
          errorCode: 'ASSET_MISSING_REQUIRED_GLYPHS',
          preview: preview as unknown as Prisma.InputJsonValue,
        },
      });
      throw new BadRequestException(
        'Engineering asset is missing required glyphs',
      );
    }
    const checksum = sha256(stableJson(asset));
    await this.prisma.$transaction(async (transaction) => {
      const latest = await transaction.handwritingAsset.findFirst({
        where: { profileId },
        orderBy: { version: 'desc' },
      });
      await transaction.handwritingAsset.updateMany({
        where: { profileId, status: HandwritingAssetStatus.ACTIVE },
        data: { status: HandwritingAssetStatus.RETIRED },
      });
      const created = await transaction.handwritingAsset.create({
        data: {
          profileId,
          version: (latest?.version ?? 0) + 1,
          schemaVersion: asset.schemaVersion,
          status: HandwritingAssetStatus.ACTIVE,
          data: asset as unknown as Prisma.InputJsonValue,
          sha256: checksum,
        },
      });
      await transaction.handwritingProfile.update({
        where: { id: profileId },
        data: {
          status: HandwritingProfileStatus.ACTIVE,
          formatVersion: asset.schemaVersion,
        },
      });
      await transaction.handwritingPreparation.update({
        where: { id: preparation.id },
        data: {
          status: HandwritingPreparationStatus.COMPLETED,
          completedAt: new Date(),
          errorCode: null,
          missingGlyphs: [],
          preview: preview as unknown as Prisma.InputJsonValue,
        },
      });
      const heldOrders = await transaction.order.findMany({
        where: {
          handwritingProfileId: profileId,
          productionHoldReason: ProductionHoldReason.HANDWRITING_NOT_READY,
        },
        select: { id: true, status: true },
      });
      await transaction.order.updateMany({
        where: {
          handwritingProfileId: profileId,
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
          handwritingProfileId: profileId,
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
            actorKind: 'ADMIN',
            actorUserId: admin.id,
            idempotencyKey: `handwriting-hold:${order.id}:${created.id}:released`,
            metadata: {
              profileId,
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
          userId: profile.ownerId!,
          type: 'HANDWRITING_READY',
          idempotencyKey: `handwriting-ready:${profile.id}:${created.version}`,
          payload: { profileId: profile.id, profileName: profile.name },
        },
        update: {},
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'ACTIVATE_HANDWRITING_ASSET',
          entityType: 'HandwritingAsset',
          entityId: created.id,
          metadata: { profileId, version: created.version, checksum },
        },
      });
    });
    void this.readiness?.reconcile().catch(() => undefined);
  }

  async processNext(): Promise<void> {
    await this.prisma.handwritingPreparation.updateMany({
      where: {
        status: {
          in: [
            HandwritingPreparationStatus.PENDING,
            HandwritingPreparationStatus.PROCESSING,
          ],
        },
      },
      data: {
        status: HandwritingPreparationStatus.AWAITING_OPERATOR_REVIEW,
        lockedAt: null,
        errorCode: 'LEGACY_ASSET_REVIEW_REQUIRED',
      },
    });
  }

  private assertUsableUser(user: User): void {
    if (user.isBlocked) throw new ForbiddenException('User access denied');
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }

  private name(value: string): string {
    const normalized = value.trim();
    if ([...normalized].length < 1 || [...normalized].length > 60) {
      throw new BadRequestException(
        'Handwriting name must contain 1-60 characters',
      );
    }
    return normalized;
  }

  private preview(
    asset: ReturnType<typeof parseHandwritingAsset>,
  ): HandwritingSamplePreview {
    if (asset.glyphs.length > MAX_GLYPHS)
      throw new BadRequestException('Too many glyphs');
    let strokeCount = 0;
    let pointCount = 0;
    for (const glyph of asset.glyphs) {
      for (const variant of glyph.variants) {
        strokeCount += variant.strokes.length;
        for (const stroke of variant.strokes)
          pointCount += stroke.points.length;
      }
    }
    if (strokeCount > MAX_STROKES || pointCount > MAX_POINTS) {
      throw new BadRequestException('Handwriting geometry is too large');
    }
    return { glyphCount: asset.glyphs.length, strokeCount, pointCount };
  }

  private async readLimited(
    stream: Readable,
    expectedSize: number,
    maximumSize = MAX_SAMPLE_SIZE,
  ): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Uint8Array);
      received += buffer.length;
      if (received > maximumSize || received > expectedSize) {
        throw new BadRequestException('Sample exceeds the size limit');
      }
      chunks.push(buffer);
    }
    if (received !== expectedSize || received === 0) {
      throw new BadRequestException('Sample size does not match metadata');
    }
    return Buffer.concat(chunks);
  }
}
