import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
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
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import { parseHandwritingAsset } from '../compiler/handwriting/handwriting-engine.js';
import { SUPPORTED_HANDWRITING_CHARACTERS } from '../compiler/handwriting/prototype-handwriting.asset.js';
import { CatalogReadinessService } from './catalog-readiness.service.js';

const MAX_SAMPLE_SIZE = 2_000_000;
const MAX_PROFILES_PER_USER = 5;
const MAX_CREATIONS_PER_DAY = 3;
const MAX_GLYPHS = 512;
const MAX_STROKES = 8_000;
const MAX_POINTS = 100_000;
const JSON_MIME_TYPES = new Set([
  'application/json',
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

@Injectable()
export class CustomHandwritingService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private workerTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Optional() private readonly readiness?: CatalogReadinessService,
  ) {}

  onApplicationBootstrap(): void {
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
      where: { ownerId: user.id, type: HandwritingProfileType.CUSTOM },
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
  ): Promise<{ preview?: HandwritingSamplePreview; missingGlyphs: string[] }> {
    const profile = await this.getOwn(user, profileId);
    const preparation = profile.preparation;
    if (
      preparation === null ||
      !(
        [
          HandwritingPreparationStatus.AWAITING_UPLOAD,
          HandwritingPreparationStatus.NEEDS_SAMPLES,
          HandwritingPreparationStatus.FAILED,
          HandwritingPreparationStatus.AWAITING_CONFIRMATION,
        ] as HandwritingPreparationStatus[]
      ).includes(preparation.status)
    ) {
      throw new ConflictException('Handwriting samples cannot be replaced now');
    }
    if (extname(input.originalName).toLowerCase() !== '.json') {
      throw new BadRequestException('Only JSON vector samples are supported');
    }
    if (!JSON_MIME_TYPES.has(input.declaredMimeType)) {
      throw new BadRequestException('Unsupported sample MIME type');
    }
    if (
      !Number.isSafeInteger(input.declaredSize) ||
      input.declaredSize <= 0 ||
      input.declaredSize > MAX_SAMPLE_SIZE
    ) {
      throw new BadRequestException('Sample size is not allowed');
    }
    const buffer = await this.readLimited(input.stream, input.declaredSize);
    const first = buffer.find((byte) => ![9, 10, 13, 32].includes(byte));
    if (first !== 0x7b) throw new BadRequestException('Invalid JSON signature');
    let raw: unknown;
    try {
      raw = JSON.parse(buffer.toString('utf8')) as unknown;
    } catch {
      throw new BadRequestException('Invalid JSON samples');
    }
    let asset;
    try {
      asset = parseHandwritingAsset(raw);
    } catch {
      throw new BadRequestException('Invalid handwriting geometry');
    }
    const preview = this.preview(asset);
    const present = new Set(asset.glyphs.map((glyph) => glyph.unicodeSequence));
    const missingGlyphs = [...SUPPORTED_HANDWRITING_CHARACTERS].filter(
      (character) => !present.has(character),
    );
    if (missingGlyphs.length > 0) {
      await this.prisma.handwritingPreparation.update({
        where: { id: preparation.id },
        data: {
          status: HandwritingPreparationStatus.NEEDS_SAMPLES,
          missingGlyphs,
          preview: preview as unknown as Prisma.InputJsonValue,
          errorCode: 'MISSING_REQUIRED_GLYPHS',
        },
      });
      return { missingGlyphs };
    }
    const storageKey = `handwriting/${user.id}/${profile.id}/samples/${randomUUID()}.json`;
    await this.storage.put(
      Readable.from(buffer),
      storageKey,
      'application/json',
      buffer.length,
    );
    try {
      const previousStorageKey = preparation.storageKey;
      await this.prisma.handwritingPreparation.update({
        where: { id: preparation.id },
        data: {
          status: HandwritingPreparationStatus.AWAITING_CONFIRMATION,
          storageKey,
          sampleSha256: createHash('sha256').update(buffer).digest('hex'),
          sampleSizeBytes: BigInt(buffer.length),
          detectedMimeType: 'application/json',
          preview: preview as unknown as Prisma.InputJsonValue,
          missingGlyphs: [],
          errorCode: null,
          lockedAt: null,
        },
      });
      if (previousStorageKey !== null && previousStorageKey !== storageKey) {
        await this.storage.delete(previousStorageKey).catch(() => undefined);
      }
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
    return { preview, missingGlyphs: [] };
  }

  async confirm(user: User, profileId: string) {
    await this.getOwn(user, profileId);
    const updated = await this.prisma.handwritingPreparation.updateMany({
      where: {
        profileId,
        ownerId: user.id,
        status: HandwritingPreparationStatus.AWAITING_CONFIRMATION,
        storageKey: { not: null },
      },
      data: {
        status: HandwritingPreparationStatus.PENDING,
        availableAt: new Date(),
        errorCode: null,
        lockedAt: null,
      },
    });
    if (updated.count !== 1)
      throw new ConflictException('Sample preview is stale');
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

  template(): Buffer {
    return Buffer.from(
      JSON.stringify(
        {
          schemaVersion: 1,
          unitsPerEm: 1000,
          ascent: 900,
          descent: 100,
          defaultAdvance: 720,
          glyphs: [
            {
              unicodeSequence: 'А',
              advanceWidth: 720,
              boundingBox: { minX: 80, minY: 80, maxX: 640, maxY: 920 },
              variants: [
                {
                  id: 'default',
                  strokes: [
                    {
                      closed: false,
                      points: [
                        { x: 100, y: 900 },
                        { x: 360, y: 100 },
                        { x: 620, y: 900 },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );
  }

  async processNext(): Promise<void> {
    const staleBefore = new Date(Date.now() - 5 * 60 * 1_000);
    const job = await this.prisma.handwritingPreparation.findFirst({
      where: {
        attempts: { lt: 5 },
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
    });
    if (job === null || job.storageKey === null) return;
    const claimed = await this.prisma.handwritingPreparation.updateMany({
      where: {
        id: job.id,
        attempts: job.attempts,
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
      },
    });
    if (claimed.count !== 1) return;
    try {
      const stat = await this.storage.stat(job.storageKey);
      if (stat === null || stat.size <= 0 || stat.size > MAX_SAMPLE_SIZE) {
        throw new Error('SAMPLE_STORAGE_MISMATCH');
      }
      const buffer = await this.readLimited(
        await this.storage.openReadStream(job.storageKey),
        stat.size,
      );
      const asset = parseHandwritingAsset(
        JSON.parse(buffer.toString('utf8')) as unknown,
      );
      this.preview(asset);
      const checksum = sha256(stableJson(asset));
      await this.prisma.$transaction(async (transaction) => {
        const profile = await transaction.handwritingProfile.findFirst({
          where: {
            id: job.profileId,
            ownerId: job.ownerId,
            type: HandwritingProfileType.CUSTOM,
          },
        });
        if (profile === null)
          throw new ForbiddenException('Profile ownership changed');
        const latest = await transaction.handwritingAsset.findFirst({
          where: { profileId: profile.id },
          orderBy: { version: 'desc' },
        });
        await transaction.handwritingAsset.updateMany({
          where: {
            profileId: profile.id,
            status: HandwritingAssetStatus.ACTIVE,
          },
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
          where: { id: job.id },
          data: {
            status: HandwritingPreparationStatus.COMPLETED,
            storageKey: null,
            lockedAt: null,
            completedAt: new Date(),
            errorCode: null,
          },
        });
        await transaction.botNotification.upsert({
          where: {
            idempotencyKey: `handwriting-ready:${profile.id}:${created.version}`,
          },
          create: {
            userId: job.ownerId,
            type: 'HANDWRITING_READY',
            idempotencyKey: `handwriting-ready:${profile.id}:${created.version}`,
            payload: { profileId: profile.id, profileName: profile.name },
          },
          update: {},
        });
      });
      await this.storage.delete(job.storageKey).catch(() => undefined);
      void this.readiness?.reconcile().catch(() => undefined);
    } catch {
      await this.storage.delete(job.storageKey).catch(() => undefined);
      await this.prisma.handwritingPreparation.update({
        where: { id: job.id },
        data: {
          status: HandwritingPreparationStatus.FAILED,
          storageKey: null,
          lockedAt: null,
          errorCode: 'HANDWRITING_PROCESSING_FAILED',
        },
      });
    }
  }

  private assertUsableUser(user: User): void {
    if (user.isBlocked) throw new ForbiddenException('User access denied');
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
  ): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Uint8Array);
      received += buffer.length;
      if (received > MAX_SAMPLE_SIZE || received > expectedSize) {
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
