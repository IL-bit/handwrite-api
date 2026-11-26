import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  CompilationStatus,
  CompilerConfigurationStatus,
  DocumentAnalysisStatus,
  HandwritingPreparationStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  OrderFileStatus,
  OrderFileType,
  OrderStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { Inject } from '@nestjs/common';
import {
  COMPILER_VERSION,
  PARSER_VERSION,
  configurationChecksum,
  parseCompilerConfiguration,
  sha256,
  stableJson,
} from './compiler-configuration.js';
import type {
  CompilationInput,
  ContentCategory,
  PageMarginsMm,
} from './compilation.types.js';
import { parsePlotterProfileConfiguration } from '../production/plotter-profile.validation.js';
import type { PlotterProfileConfiguration } from '../production/production.types.js';
import {
  findMediaPlacement,
  plotterSheetMarginsMm,
} from '../production/workspace-placement.js';
import {
  type MediaFormat,
  mediaFormatOf,
  pageGeometryForMedia,
} from '../document-processing/paper-size.js';
import { assetSupportsCursive } from './handwriting/cursive.js';
import { HandwritingFontProvider } from '../handwriting/handwriting-font.provider.js';

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}

/**
 * Largest unreachable strip per sheet side across the verified plotter
 * profiles that have a verified placement for the order media. The layout
 * takes max(document margin, this) so text never lands under the clamps.
 */
export async function plotterMarginsFor(
  transaction: Pick<Prisma.TransactionClient, 'plotterProfile'>,
  mediaCode: string | null,
  mediaFormat: MediaFormat,
): Promise<PageMarginsMm | null> {
  if (mediaCode === null) return null;
  const profiles = await transaction.plotterProfile.findMany({
    where: { status: 'VERIFIED' },
    select: { configuration: true },
  });
  let result: PageMarginsMm | null = null;
  for (const profile of profiles) {
    let configuration: PlotterProfileConfiguration;
    try {
      configuration = parsePlotterProfileConfiguration(profile.configuration);
    } catch {
      continue;
    }
    const placement = findMediaPlacement(
      configuration.supportedMediaPlacements,
      mediaCode,
      mediaFormat,
      true,
    );
    if (placement !== undefined) {
      const margins = plotterSheetMarginsMm(
        placement,
        configuration.workspace,
        configuration.axisDirections,
      );
      if (margins === null) continue;
      result =
        result === null
          ? margins
          : {
              top: Math.max(result.top, margins.top),
              right: Math.max(result.right, margins.right),
              bottom: Math.max(result.bottom, margins.bottom),
              left: Math.max(result.left, margins.left),
            };
    }
  }
  return result;
}

function semanticInputChecksum(input: CompilationInput): string {
  return sha256(stableJson({ ...input, compilationId: '', createdAt: '' }));
}

function contentFlag(summary: Prisma.JsonValue | null, name: string): boolean {
  return typeof summary === 'object' &&
    summary !== null &&
    !Array.isArray(summary)
    ? Boolean((summary as Record<string, Prisma.JsonValue>)[name])
    : false;
}

function contentCount(summary: Prisma.JsonValue | null, name: string): number {
  if (typeof summary !== 'object' || summary === null || Array.isArray(summary))
    return 0;
  const value = (summary as Record<string, Prisma.JsonValue>)[name];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

@Injectable()
export class CompilationApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly handwritingFonts: HandwritingFontProvider,
  ) {}

  async startCompilation(admin: User, orderId: string, idempotencyKey: string) {
    this.assertAdmin(admin);
    return this.start(
      { userId: admin.id, automatic: false },
      orderId,
      idempotencyKey,
    );
  }

  /**
   * Automatic compilation after payment (production.job-queued.v1). There is
   * no interactive actor: the compilation is attributed to the active
   * administrator as requester, and the order event is recorded as SYSTEM.
   */
  async startCompilationForSystem(orderId: string, idempotencyKey: string) {
    const admin = await this.prisma.user.findFirst({
      where: { role: UserRole.ADMIN, isBlocked: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (admin === null) {
      throw new ConflictException({
        code: 'ADMIN_USER_REQUIRED',
        message: 'An active administrator is required for compilation',
      });
    }
    return this.start(
      { userId: admin.id, automatic: true },
      orderId,
      idempotencyKey,
    );
  }

  private async start(
    actor: { userId: string; automatic: boolean },
    orderId: string,
    idempotencyKey: string,
  ) {
    if (idempotencyKey.length === 0 || idempotencyKey.length > 191) {
      throw new ConflictException('Invalid idempotency key');
    }
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const lockedOrder = await transaction.$queryRaw<
            Array<{ id: string }>
          >(
            Prisma.sql`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`,
          );
          if (lockedOrder.length === 0) {
            throw new NotFoundException('Order not found');
          }
          const existing = await transaction.compilationJob.findUnique({
            where: { idempotencyKey },
            include: { compilation: true },
          });
          if (existing !== null) {
            if (existing.compilation.orderId !== orderId) {
              throw new ConflictException(
                'Idempotency key belongs to another order',
              );
            }
            return existing.compilation;
          }
          const order = await transaction.order.findUnique({
            where: { id: orderId },
            include: {
              selectedMediaType: { select: { code: true, metadata: true } },
            },
          });
          if (order === null) throw new NotFoundException('Order not found');
          if (order.productionHoldReason === 'HANDWRITING_NOT_READY') {
            throw new ConflictException({
              code: 'HANDWRITING_NOT_READY',
              message: 'Verified handwriting asset is required for compilation',
            });
          }
          if (
            (order.status !== OrderStatus.PAID &&
              order.status !== OrderStatus.QUEUED &&
              order.status !== OrderStatus.IN_PRODUCTION &&
              order.status !== OrderStatus.READY) ||
            order.paymentHold
          ) {
            throw new ConflictException(
              'Order is not eligible for compilation',
            );
          }
          if (order.handwritingProfileId === null) {
            throw new ConflictException('Handwriting profile is required');
          }
          const source = await transaction.orderFile.findFirst({
            where: {
              orderId,
              type: OrderFileType.SOURCE_DOCX,
              status: OrderFileStatus.READY,
              isCurrent: true,
            },
          });
          if (source === null)
            throw new ConflictException('Current source DOCX is required');
          const analysis = await transaction.documentAnalysis.findFirst({
            where: {
              orderId,
              orderFileId: source.id,
              status: DocumentAnalysisStatus.COMPLETED,
            },
            orderBy: { version: 'desc' },
          });
          if (
            analysis === null ||
            analysis.pageCount === null ||
            analysis.rendererName === null ||
            analysis.rendererVersion === null
          ) {
            throw new ConflictException(
              'Completed document analysis is required',
            );
          }
          const [profile, handwritingFont, configurationRecord, selections] =
            await Promise.all([
              transaction.handwritingProfile.findFirst({
                where: {
                  id: order.handwritingProfileId,
                  status: HandwritingProfileStatus.ACTIVE,
                  OR: [
                    {
                      type: HandwritingProfileType.PRESET,
                      ownerId: null,
                    },
                    {
                      type: HandwritingProfileType.CUSTOM,
                      ownerId: order.userId,
                      preparation: {
                        is: { status: HandwritingPreparationStatus.COMPLETED },
                      },
                    },
                  ],
                },
              }),
              this.handwritingFonts.getActive(
                order.handwritingProfileId,
                transaction,
              ),
              transaction.compilerConfigurationVersion.findFirst({
                where: { status: CompilerConfigurationStatus.ACTIVE },
                orderBy: { version: 'desc' },
              }),
              transaction.orderToolSelection.findMany({
                where: { orderId, analysisId: analysis.id },
              }),
            ]);
          if (profile === null) {
            throw new ConflictException('Handwriting profile is unavailable');
          }
          if (configurationRecord === null) {
            throw new ConflictException(
              'Active compiler configuration is required',
            );
          }
          const configuration = parseCompilerConfiguration(
            configurationRecord.configuration,
          );
          if (
            configurationChecksum(configuration) !==
            configurationRecord.checksum
          ) {
            throw new ConflictException(
              'Compiler configuration checksum mismatch',
            );
          }
          const contentCategories: ContentCategory[] = ['MAIN_TEXT'];
          if (contentCount(analysis.contentSummary, 'headings') > 0)
            contentCategories.push('HEADINGS');
          if (
            contentFlag(analysis.contentSummary, 'bold') ||
            contentFlag(analysis.contentSummary, 'italic') ||
            contentFlag(analysis.contentSummary, 'underline') ||
            contentCount(analysis.contentSummary, 'textColors') > 0
          ) {
            contentCategories.push('EMPHASIS');
          }
          const toolsByCategory = Object.fromEntries(
            selections.map((selection) => [
              selection.category,
              selection.toolId,
            ]),
          ) as Partial<Record<ContentCategory, string>>;
          const missingCategory = contentCategories.find(
            (category) => toolsByCategory[category] === undefined,
          );
          if (missingCategory !== undefined) {
            throw new ConflictException(
              `Tool mapping is required for ${missingCategory}`,
            );
          }
          const mediaMetadata = order.selectedMediaType?.metadata ?? null;
          const pageGeometry = pageGeometryForMedia(mediaMetadata);
          const plotterMarginsMm = await plotterMarginsFor(
            transaction,
            order.selectedMediaType?.code ?? order.mediaType ?? null,
            mediaFormatOf(mediaMetadata),
          );
          if (
            order.writingStyle === 'CURSIVE' &&
            !assetSupportsCursive(handwritingFont.asset)
          ) {
            throw new ConflictException('CURSIVE_NOT_AVAILABLE');
          }
          const compilationId = randomUUID();
          const createdAt = new Date();
          const input: CompilationInput = {
            schemaVersion: 1,
            compilationId,
            orderId,
            orderVersion: order.version,
            sourceFileId: source.id,
            sourceSha256: source.sha256,
            documentAnalysisId: analysis.id,
            documentAnalysisVersion: analysis.version,
            parserVersion: PARSER_VERSION,
            renderer: {
              name: analysis.rendererName,
              version: analysis.rendererVersion,
            },
            pageCount: analysis.pageCount,
            paperSizes: analysis.paperSizes,
            contentCategories,
            handwritingProfileId: order.handwritingProfileId,
            handwritingAsset: {
              id: handwritingFont.id,
              version: handwritingFont.version,
              sha256: handwritingFont.checksum,
            },
            toolsByCategory,
            density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
            compilerConfiguration: {
              id: configurationRecord.id,
              version: configurationRecord.version,
              checksum: configurationRecord.checksum,
            },
            ...(plotterMarginsMm === null ? {} : { plotterMarginsMm }),
            ...(pageGeometry === null
              ? {}
              : {
                  pageGeometry: {
                    ...pageGeometry,
                    ...(pageGeometry.grid === undefined
                      ? {}
                      : { grid: { ...pageGeometry.grid } }),
                  },
                }),
            ...(order.writingStyle === 'CURSIVE'
              ? { writingStyle: 'CURSIVE' as const }
              : {}),
            createdAt: createdAt.toISOString(),
          };
          const compilation = await transaction.compilation.create({
            data: {
              id: compilationId,
              orderId,
              sourceFileId: source.id,
              documentAnalysisId: analysis.id,
              handwritingProfileId: order.handwritingProfileId,
              handwritingAssetId: handwritingFont.id,
              compilerConfigurationId: configurationRecord.id,
              requestedByUserId: actor.userId,
              inputSnapshot: input as unknown as Prisma.InputJsonValue,
              inputChecksum: semanticInputChecksum(input),
              compilerVersion: COMPILER_VERSION,
              configurationVersion: configurationRecord.version,
              createdAt,
            },
          });
          await transaction.compilationJob.create({
            data: { compilationId, idempotencyKey },
          });
          await transaction.orderEvent.create({
            data: {
              orderId,
              type: 'COMPILATION_QUEUED',
              actorKind: actor.automatic ? 'SYSTEM' : 'ADMIN',
              actorUserId: actor.automatic ? null : actor.userId,
              idempotencyKey: `compilation:${compilationId}:queued`,
              metadata: { compilationId },
            },
          });
          await transaction.adminAuditEvent.create({
            data: {
              actorUserId: actor.userId,
              action: actor.automatic
                ? 'START_COMPILATION_AUTOMATIC'
                : 'START_COMPILATION',
              entityType: 'Compilation',
              entityId: compilationId,
              metadata: { orderId, automatic: actor.automatic },
            },
          });
          return compilation;
        },
        {
          maxWait: 15_000,
          timeout: 30_000,
        },
      );
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const existing = await this.prisma.compilationJob.findUnique({
          where: { idempotencyKey },
          include: { compilation: true },
        });
        if (existing !== null) return existing.compilation;
        throw new ConflictException('An active compilation already exists');
      }
      throw error;
    }
  }

  async cancelCompilation(admin: User, compilationId: string): Promise<void> {
    this.assertAdmin(admin);
    await this.prisma.$transaction(async (transaction) => {
      const cancelled = await transaction.compilation.updateMany({
        where: { id: compilationId, status: CompilationStatus.QUEUED },
        data: { status: CompilationStatus.CANCELLED, completedAt: new Date() },
      });
      if (cancelled.count !== 1)
        throw new ConflictException('Compilation cannot be cancelled');
      await transaction.compilationJob.updateMany({
        where: { compilationId, status: 'PENDING' },
        data: { status: 'CANCELLED', lockedAt: null },
      });
    });
  }

  async getCompilationStatus(admin: User, compilationId: string) {
    this.assertAdmin(admin);
    const compilation = await this.prisma.compilation.findUnique({
      where: { id: compilationId },
      include: {
        artifacts: {
          orderBy: [{ kind: 'asc' }, { pageNumber: 'asc' }],
        },
      },
    });
    if (compilation === null)
      throw new NotFoundException('Compilation not found');
    return compilation;
  }

  async getArtifact(
    user: User,
    artifactId: string,
  ): Promise<{ body: Buffer; mediaType: string }> {
    const artifact = await this.prisma.compilationArtifact.findUnique({
      where: { id: artifactId },
      include: { compilation: { include: { order: true } } },
    });
    if (artifact === null) throw new NotFoundException('Artifact not found');
    if (
      user.role !== UserRole.ADMIN &&
      artifact.compilation.order.userId !== user.id
    ) {
      throw new ForbiddenException('Artifact access denied');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of await this.storage.openReadStream(
      artifact.storageKey,
    )) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    const body = Buffer.concat(chunks);
    if (
      body.length !== Number(artifact.sizeBytes) ||
      sha256(body) !== artifact.sha256
    ) {
      throw new ConflictException('Artifact checksum mismatch');
    }
    return { body, mediaType: artifact.mediaType };
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN)
      throw new ForbiddenException('Admin access required');
  }
}

export { semanticInputChecksum };
