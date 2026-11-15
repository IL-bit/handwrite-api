import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { User } from '../../generated/prisma/client.js';
import {
  DocumentAnalysisStatus,
  DocumentJobStatus,
  OrderActorKind,
  OrderFileStatus,
  OrderStatus,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { RETRYABLE_ANALYSIS_FAILURES } from './analysis-failure.js';
import { DocxValidatorService } from './docx-validator.service.js';

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ALLOWED_DECLARED_MIME_TYPES = new Set([
  DOCX_MIME,
  'application/octet-stream',
]);

/** Bumped with the paper size policy (Letter/no-pgSz normalization). */
export const DOCX_ANALYZER_VERSION = 'docx-structure-v2';

export interface IncomingDocument {
  originalName: string;
  declaredMimeType: string;
  declaredSize: number;
  stream: Readable;
}

export interface AcceptedDocument {
  fileId: string;
  analysisId: string;
}

export function normalizeDocumentFilename(value: string): string {
  const normalized = [...value]
    .filter((character) => {
      const point = character.codePointAt(0) ?? 0;
      return point > 31 && point !== 127;
    })
    .join('')
    .trim();
  const characters = [...normalized];
  const shortened =
    characters.length <= 255
      ? normalized
      : normalized.toLowerCase().endsWith('.docx')
        ? `${characters.slice(0, 250).join('')}.docx`
        : characters.slice(0, 255).join('');
  return shortened.length === 0 ? 'document.docx' : shortened;
}

@Injectable()
export class DocumentProcessingService {
  private readonly maxSize: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly validator: DocxValidatorService,
    config: ConfigService<EnvironmentVariables, true>,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {
    this.maxSize = config.get('DOCUMENT_MAX_SIZE_BYTES', { infer: true });
  }

  async acceptDocument(
    user: User,
    orderId: string,
    document: IncomingDocument,
    idempotencyKey: string,
  ): Promise<AcceptedDocument> {
    const originalName = normalizeDocumentFilename(document.originalName);
    if (extname(originalName).toLowerCase() !== '.docx') {
      throw new BadRequestException('Only DOCX files are supported');
    }
    if (!ALLOWED_DECLARED_MIME_TYPES.has(document.declaredMimeType)) {
      throw new BadRequestException('Unsupported document MIME type');
    }
    if (
      !Number.isSafeInteger(document.declaredSize) ||
      document.declaredSize <= 0 ||
      document.declaredSize > this.maxSize
    ) {
      throw new BadRequestException('Document size is not allowed');
    }

    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (order === null) throw new NotFoundException('Order not found');
    if (order.userId !== user.id)
      throw new ForbiddenException('Order access denied');
    if (
      order.status !== OrderStatus.CREATED &&
      order.status !== OrderStatus.CONFIGURING &&
      order.status !== OrderStatus.AWAITING_PAYMENT
    ) {
      throw new ConflictException('Order cannot be changed');
    }
    if (
      order.status === OrderStatus.AWAITING_PAYMENT &&
      (await this.prisma.invoice.count({
        where: { orderId: order.id, status: 'ISSUED' },
      })) > 0
    ) {
      throw new ConflictException('Issued invoice must be replaced or expire');
    }

    const directory = await mkdtemp(join(tmpdir(), 'handwrite-upload-'));
    const path = join(directory, 'source.docx');
    const hash = createHash('sha256');
    let receivedSize = 0;
    try {
      const limiter = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          receivedSize += chunk.length;
          if (
            receivedSize > this.maxSize ||
            receivedSize > document.declaredSize
          ) {
            callback(
              new BadRequestException('Document exceeds the size limit'),
            );
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(
        document.stream,
        limiter,
        createWriteStream(path, { flags: 'wx' }),
      );
      if (receivedSize !== document.declaredSize || receivedSize === 0) {
        throw new BadRequestException('Document size does not match metadata');
      }
      await this.validator.validateFile(path);

      const fileId = randomUUID();
      const analysisId = randomUUID();
      const storageKey = `orders/${order.id}/source/${fileId}.docx`;
      await this.storage.put(
        createReadStream(path),
        storageKey,
        DOCX_MIME,
        receivedSize,
      );
      try {
        await this.prisma.$transaction(async (transaction) => {
          const currentOrder = await transaction.order.findUnique({
            where: { id: order.id },
          });
          if (currentOrder === null || currentOrder.userId !== user.id) {
            throw new ForbiddenException('Order access denied');
          }
          if (
            currentOrder.status !== OrderStatus.CREATED &&
            currentOrder.status !== OrderStatus.CONFIGURING &&
            currentOrder.status !== OrderStatus.AWAITING_PAYMENT
          ) {
            throw new ConflictException('Order cannot be changed');
          }
          if (
            currentOrder.status === OrderStatus.AWAITING_PAYMENT &&
            (await transaction.invoice.count({
              where: { orderId: order.id, status: 'ISSUED' },
            })) > 0
          ) {
            throw new ConflictException(
              'Issued invoice must be replaced or expire',
            );
          }
          const now = new Date();
          await transaction.orderFile.updateMany({
            where: { orderId: order.id, isCurrent: true },
            data: {
              isCurrent: false,
              deleteAfter: now,
            },
          });
          await transaction.documentJob.updateMany({
            where: {
              status: DocumentJobStatus.PENDING,
              analysis: { orderId: order.id },
            },
            data: {
              status: DocumentJobStatus.FAILED,
              lastErrorCode: 'ANALYSIS_SUPERSEDED',
            },
          });
          await transaction.documentAnalysis.updateMany({
            where: {
              orderId: order.id,
              status: DocumentAnalysisStatus.PENDING,
            },
            data: {
              status: DocumentAnalysisStatus.FAILED,
              failureCode: 'ANALYSIS_SUPERSEDED',
              completedAt: now,
            },
          });
          await transaction.priceQuote.updateMany({
            where: {
              orderId: order.id,
              // ACCEPTED too: a quote accepted for the old file must never
              // back an invoice for the new one (issued invoices are refused
              // above, drafts are cancelled below).
              status: {
                in: ['CALCULATED', 'REQUIRES_REVIEW', 'OFFERED', 'ACCEPTED'],
              },
            },
            data: { status: 'SUPERSEDED' },
          });
          await transaction.invoice.updateMany({
            where: { orderId: order.id, status: 'DRAFT' },
            data: { status: 'CANCELLED', cancelledAt: now },
          });
          await transaction.capacityReservation.updateMany({
            where: { orderId: order.id, status: 'HELD' },
            data: { status: 'RELEASED' },
          });
          await transaction.capacityReviewRequest.updateMany({
            where: { orderId: order.id, status: 'PENDING' },
            data: { status: 'CANCELLED' },
          });
          await transaction.orderFile.create({
            data: {
              id: fileId,
              orderId: order.id,
              originalName,
              declaredMimeType: document.declaredMimeType,
              detectedMimeType: DOCX_MIME,
              sizeBytes: BigInt(receivedSize),
              sha256: hash.digest('hex'),
              storageKey,
              status: OrderFileStatus.READY,
              isCurrent: true,
              deleteAfter: null,
            },
          });
          await transaction.documentAnalysis.create({
            data: {
              id: analysisId,
              orderId: order.id,
              orderFileId: fileId,
              version: 1,
              analyzerVersion: DOCX_ANALYZER_VERSION,
            },
          });
          await transaction.documentJob.create({
            data: {
              analysisId,
              idempotencyKey: `analyze:${analysisId}:1`,
            },
          });
          await transaction.order.update({
            where: { id: order.id },
            data: {
              status: OrderStatus.CONFIGURING,
              a3RiskAcceptedAt: null,
              a3RiskAcceptedAnalysisId: null,
              version: { increment: 1 },
            },
          });
          await transaction.orderEvent.create({
            data: {
              orderId: order.id,
              type: 'SOURCE_DOCX_ACCEPTED',
              actorKind: OrderActorKind.USER,
              actorUserId: user.id,
              idempotencyKey,
              metadata: { fileId, analysisId, sizeBytes: receivedSize },
            },
          });
        });
      } catch (error) {
        await this.storage.delete(storageKey).catch(() => undefined);
        throw error;
      }
      return { fileId, analysisId };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async validateStoredSize(key: string, expectedSize: number): Promise<void> {
    const object = await this.storage.stat(key);
    if (object === null || object.size !== expectedSize) {
      throw new Error('STORAGE_SIZE_MISMATCH');
    }
  }

  /**
   * «🔄 Повторить анализ» after a temporary failure: analyzes the current
   * file again as a new analysis version, without a new upload.
   */
  async retryAnalysis(
    user: User,
    orderId: string,
  ): Promise<{ analysisId: string }> {
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
        include: {
          files: {
            where: { isCurrent: true },
            take: 1,
            include: { analyses: { orderBy: { version: 'desc' }, take: 1 } },
          },
        },
      });
      if (order === null) throw new NotFoundException('Order not found');
      if (order.userId !== user.id) {
        throw new ForbiddenException('Order access denied');
      }
      if (
        order.status !== OrderStatus.CREATED &&
        order.status !== OrderStatus.CONFIGURING
      ) {
        throw new ConflictException('Order cannot be changed');
      }
      const file = order.files[0];
      const latest = file?.analyses[0];
      if (
        file === undefined ||
        latest === undefined ||
        latest.status !== DocumentAnalysisStatus.FAILED ||
        latest.failureCode === null ||
        !RETRYABLE_ANALYSIS_FAILURES.has(latest.failureCode)
      ) {
        throw new ConflictException('Document analysis cannot be retried');
      }
      const analysisId = randomUUID();
      await transaction.documentAnalysis.create({
        data: {
          id: analysisId,
          orderId: order.id,
          orderFileId: file.id,
          version: latest.version + 1,
          analyzerVersion: DOCX_ANALYZER_VERSION,
        },
      });
      await transaction.documentJob.create({
        data: {
          analysisId,
          idempotencyKey: `analyze:${analysisId}:1`,
        },
      });
      await transaction.orderEvent.create({
        data: {
          orderId: order.id,
          type: 'DOCUMENT_ANALYSIS_RETRY_REQUESTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          metadata: { analysisId, previousAnalysisId: latest.id },
        },
      });
      return { analysisId };
    });
  }
}
