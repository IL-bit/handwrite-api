import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import {
  DocumentAnalysisStatus,
  DocumentJobStatus,
  OrderActorKind,
  OrderFileStatus,
} from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { DocxAnalyzerService } from './docx-analyzer.service.js';
import {
  DocxValidatorService,
  InvalidDocxError,
} from './docx-validator.service.js';
import {
  DOCUMENT_RENDERER,
  type DocumentRenderer,
} from './renderer/document-renderer.port.js';
import { DocumentRenderError } from './renderer/libreoffice-document-renderer.js';
import { writeDocxWithPageGeometry } from './docx-page-geometry.js';
import { MEDIA_PAGE_GEOMETRY } from './paper-size.js';

const JOB_INTERVAL_MS = 2_000;
const JOB_LEASE_MS = 5 * 60 * 1000;
const MAX_JOB_ATTEMPTS = 3;

export const DOCUMENT_ANALYSIS_TEMPORARY_ERROR =
  'DOCUMENT_ANALYSIS_TEMPORARY_ERROR';
export const DOCUMENT_ANALYSIS_INTERNAL_ERROR =
  'DOCUMENT_ANALYSIS_INTERNAL_ERROR';

/** Renderer failures caused by the environment, not by the document. */
const TRANSIENT_RENDER_CODES = new Set([
  'RENDERER_TIMEOUT',
  'RENDERER_UNAVAILABLE',
]);
/** Node system errors worth retrying (storage, file system, network). */
const TRANSIENT_SYSTEM_CODES = new Set([
  'EAGAIN',
  'EBUSY',
  'ECONNREFUSED',
  'ECONNRESET',
  'EMFILE',
  'ENFILE',
  'ENOSPC',
  'EPIPE',
  'ETIMEDOUT',
]);

export type AnalysisStage = 'download' | 'analysis';

export interface AnalysisErrorClassification {
  code: string;
  permanent: boolean;
}

/**
 * Only storage, file system and timeout failures are retried. Document
 * defects fail at once with their own code; unexpected exceptions fail with
 * an internal code instead of being retried as "temporary".
 */
export function classifyAnalysisError(
  error: unknown,
  stage: AnalysisStage,
): AnalysisErrorClassification {
  if (error instanceof InvalidDocxError) {
    return { code: error.code, permanent: true };
  }
  if (error instanceof DocumentRenderError) {
    return {
      code: error.code,
      permanent: !TRANSIENT_RENDER_CODES.has(error.code),
    };
  }
  const systemCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (
    stage === 'download' ||
    (typeof systemCode === 'string' && TRANSIENT_SYSTEM_CODES.has(systemCode))
  ) {
    return { code: DOCUMENT_ANALYSIS_TEMPORARY_ERROR, permanent: false };
  }
  return { code: DOCUMENT_ANALYSIS_INTERNAL_ERROR, permanent: true };
}

/** Error facts for logs: never the document content. */
function errorFacts(error: unknown): Record<string, string> {
  if (!(error instanceof Error)) return { errorName: typeof error };
  return {
    errorName: error.name,
    errorMessage: error.message.slice(0, 300),
  };
}

@Injectable()
export class DocumentProcessingWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly validator: DocxValidatorService,
    private readonly analyzer: DocxAnalyzerService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(DOCUMENT_RENDERER) private readonly renderer: DocumentRenderer,
    @InjectPinoLogger(DocumentProcessingWorker.name)
    private readonly logger: PinoLogger,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.runSafely(), JOB_INTERVAL_MS);
    this.timer.unref();
    void this.runSafely();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.processAnalysisJob();
      await this.cleanupOneFile();
    } finally {
      this.running = false;
    }
  }

  private async runSafely(): Promise<void> {
    try {
      await this.runOnce();
    } catch {
      this.logger.warn(
        { errorCode: 'DOCUMENT_WORKER_FAILED' },
        'Document worker iteration failed',
      );
    }
  }

  private async processAnalysisJob(): Promise<void> {
    const staleBefore = new Date(Date.now() - JOB_LEASE_MS);
    const abandoned = await this.prisma.documentJob.findMany({
      where: {
        status: DocumentJobStatus.PROCESSING,
        attempts: { gte: MAX_JOB_ATTEMPTS },
        lockedAt: { lt: staleBefore },
      },
      select: { id: true, analysisId: true },
      take: 50,
    });
    if (abandoned.length > 0) {
      // The analysis must leave PROCESSING too, or the client waits forever.
      await this.prisma.$transaction([
        this.prisma.documentJob.updateMany({
          where: {
            id: { in: abandoned.map(({ id }) => id) },
            status: DocumentJobStatus.PROCESSING,
          },
          data: {
            status: DocumentJobStatus.FAILED,
            lockedAt: null,
            lastErrorCode: 'DOCUMENT_JOB_LEASE_EXHAUSTED',
          },
        }),
        this.prisma.documentAnalysis.updateMany({
          where: {
            id: { in: abandoned.map(({ analysisId }) => analysisId) },
            status: {
              in: [
                DocumentAnalysisStatus.PENDING,
                DocumentAnalysisStatus.PROCESSING,
              ],
            },
          },
          data: {
            status: DocumentAnalysisStatus.FAILED,
            failureCode: 'DOCUMENT_JOB_LEASE_EXHAUSTED',
            completedAt: new Date(),
          },
        }),
      ]);
      this.logger.error(
        { errorCode: 'DOCUMENT_JOB_LEASE_EXHAUSTED', jobs: abandoned.length },
        'Document analysis jobs abandoned after lease expiry',
      );
    }
    const candidate = await this.prisma.documentJob.findFirst({
      where: {
        attempts: { lt: MAX_JOB_ATTEMPTS },
        availableAt: { lte: new Date() },
        OR: [
          { status: DocumentJobStatus.PENDING },
          {
            status: DocumentJobStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
      include: { analysis: { include: { orderFile: true } } },
    });
    if (candidate === null) return;
    const claimed = await this.prisma.documentJob.updateMany({
      where: {
        id: candidate.id,
        attempts: candidate.attempts,
        OR: [
          { status: DocumentJobStatus.PENDING },
          {
            status: DocumentJobStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      data: {
        status: DocumentJobStatus.PROCESSING,
        lockedAt: new Date(),
        attempts: { increment: 1 },
        lastErrorCode: null,
      },
    });
    if (claimed.count !== 1) return;

    await this.prisma.documentAnalysis.update({
      where: { id: candidate.analysisId },
      data: {
        status: DocumentAnalysisStatus.PROCESSING,
        startedAt: new Date(),
      },
    });
    const directory = await mkdtemp(join(tmpdir(), 'handwrite-analysis-'));
    const path = join(directory, 'source.docx');
    let stage: AnalysisStage = 'download';
    try {
      await pipeline(
        await this.storage.openReadStream(
          candidate.analysis.orderFile.storageKey,
        ),
        createWriteStream(path, { flags: 'wx' }),
      );
      stage = 'analysis';
      const validated = await this.validator.validateFile(path);
      const structural = this.analyzer.analyze(validated);
      const rendered = await this.renderer.render(path);
      const unsupportedPaper = structural.warnings.includes(
        'UNSUPPORTED_PAPER_SIZE',
      );
      // The same text on the A5 media page (135 × 190 mm, no Word margins):
      // the volume, and so the price, of A5 sheets and notebook orders.
      let a5PageCount: number | null = null;
      const a5Geometry = MEDIA_PAGE_GEOMETRY.A5;
      if (!unsupportedPaper && a5Geometry !== null) {
        const a5Path = join(directory, 'source-a5.docx');
        await writeDocxWithPageGeometry(path, a5Path, a5Geometry);
        a5PageCount = (await this.renderer.render(a5Path)).pageCount;
      }
      await this.prisma.$transaction(async (transaction) => {
        await transaction.documentAnalysis.update({
          where: { id: candidate.analysisId },
          data: {
            status: unsupportedPaper
              ? DocumentAnalysisStatus.FAILED
              : DocumentAnalysisStatus.COMPLETED,
            // A failed analysis has no usable volume: the order card must
            // not show «Объём: N стр.» for it.
            pageCount: unsupportedPaper ? null : rendered.pageCount,
            a5PageCount,
            paperSizes:
              structural.paperSizes as unknown as Prisma.InputJsonValue,
            contentSummary: structural.contentSummary,
            warnings: structural.warnings,
            rendererName: rendered.rendererName,
            rendererVersion: rendered.rendererVersion,
            completedAt: new Date(),
            failureCode: unsupportedPaper ? 'UNSUPPORTED_PAPER_SIZE' : null,
          },
        });
        await transaction.documentJob.update({
          where: { id: candidate.id },
          data: {
            status: unsupportedPaper
              ? DocumentJobStatus.FAILED
              : DocumentJobStatus.COMPLETED,
            lastErrorCode: unsupportedPaper ? 'UNSUPPORTED_PAPER_SIZE' : null,
            lockedAt: null,
          },
        });
        const currentFile = await transaction.orderFile.findUnique({
          where: { id: candidate.analysis.orderFile.id },
          select: { isCurrent: true },
        });
        if (currentFile?.isCurrent === true) {
          const order = await transaction.order.findUniqueOrThrow({
            where: { id: candidate.analysis.orderId },
            select: { userId: true },
          });
          await transaction.orderEvent.create({
            data: {
              orderId: candidate.analysis.orderId,
              type: unsupportedPaper
                ? 'DOCUMENT_ANALYSIS_FAILED'
                : 'DOCUMENT_ANALYSIS_COMPLETED',
              actorKind: OrderActorKind.SYSTEM,
              metadata: { analysisId: candidate.analysisId },
            },
          });
          await transaction.telegramNotification.upsert({
            where: { documentAnalysisId: candidate.analysisId },
            create: {
              userId: order.userId,
              documentAnalysisId: candidate.analysisId,
              type: unsupportedPaper
                ? 'DOCUMENT_ANALYSIS_FAILED'
                : 'DOCUMENT_ANALYSIS_COMPLETED',
            },
            update: {
              type: unsupportedPaper
                ? 'DOCUMENT_ANALYSIS_FAILED'
                : 'DOCUMENT_ANALYSIS_COMPLETED',
              status: 'PENDING',
              attempts: 0,
              availableAt: new Date(),
              lockedAt: null,
              lastErrorCode: null,
            },
          });
        }
      });
    } catch (error) {
      const { code, permanent } = classifyAnalysisError(error, stage);
      const exhausted = permanent || candidate.attempts + 1 >= MAX_JOB_ATTEMPTS;
      const facts = {
        analysisId: candidate.analysisId,
        errorCode: code,
        stage,
        attempt: candidate.attempts + 1,
        ...errorFacts(error),
      };
      if (exhausted && !permanent) {
        this.logger.error(facts, 'Document analysis retries exhausted');
      } else {
        this.logger.warn(facts, 'Document analysis failed');
      }
      await this.prisma.$transaction(async (transaction) => {
        await transaction.documentAnalysis.update({
          where: { id: candidate.analysisId },
          data: {
            status: exhausted
              ? DocumentAnalysisStatus.FAILED
              : DocumentAnalysisStatus.PENDING,
            failureCode: code,
            completedAt: exhausted ? new Date() : null,
          },
        });
        await transaction.documentJob.update({
          where: { id: candidate.id },
          data: exhausted
            ? {
                status: DocumentJobStatus.FAILED,
                lastErrorCode: code,
                lockedAt: null,
              }
            : {
                status: DocumentJobStatus.PENDING,
                lastErrorCode: code,
                lockedAt: null,
                availableAt: new Date(Date.now() + 10_000),
              },
        });
        if (exhausted) {
          const currentFile = await transaction.orderFile.findUnique({
            where: { id: candidate.analysis.orderFile.id },
            select: { isCurrent: true },
          });
          if (currentFile?.isCurrent === true) {
            const order = await transaction.order.findUniqueOrThrow({
              where: { id: candidate.analysis.orderId },
              select: { userId: true },
            });
            await transaction.orderEvent.create({
              data: {
                orderId: candidate.analysis.orderId,
                type: 'DOCUMENT_ANALYSIS_FAILED',
                actorKind: OrderActorKind.SYSTEM,
                metadata: {
                  analysisId: candidate.analysisId,
                  failureCode: code,
                },
              },
            });
            await transaction.telegramNotification.upsert({
              where: { documentAnalysisId: candidate.analysisId },
              create: {
                userId: order.userId,
                documentAnalysisId: candidate.analysisId,
                type: 'DOCUMENT_ANALYSIS_FAILED',
              },
              update: {
                type: 'DOCUMENT_ANALYSIS_FAILED',
                status: 'PENDING',
                attempts: 0,
                availableAt: new Date(),
                lockedAt: null,
                lastErrorCode: null,
              },
            });
          }
        }
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async cleanupOneFile(): Promise<void> {
    const file = await this.prisma.orderFile.findFirst({
      where: {
        isCurrent: false,
        deleteAfter: { lte: new Date() },
        status: { in: [OrderFileStatus.READY, OrderFileStatus.DELETE_FAILED] },
        deleteAttempts: { lt: 5 },
      },
      orderBy: { deleteAfter: 'asc' },
    });
    if (file === null) return;
    try {
      await this.storage.delete(file.storageKey);
      await this.prisma.orderFile.update({
        where: { id: file.id },
        data: {
          status: OrderFileStatus.DELETED,
          deletedAt: new Date(),
          deleteAttempts: { increment: 1 },
        },
      });
    } catch {
      await this.prisma.orderFile.update({
        where: { id: file.id },
        data: {
          status: OrderFileStatus.DELETE_FAILED,
          deleteAttempts: { increment: 1 },
          deleteAfter: new Date(Date.now() + 60_000),
        },
      });
    }
  }
}
