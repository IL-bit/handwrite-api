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
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  InvoiceStatus,
  OrderFileStatus,
  OrderFileType,
  PaymentAttemptStatus,
  PaymentJobType,
  PaymentMethod,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import {
  USDT_EVIDENCE_POLICY,
  type UsdtEvidencePolicy,
} from './payments.policy.js';
import { normalizeTransactionHash } from './payment-details.validation.js';
import {
  ReceiptValidatorService,
  type ScreenshotMimeType,
} from './receipt-validator.service.js';

const PDF_MIME = 'application/pdf';
const ALLOWED_RECEIPT_MIME_TYPES = new Set([
  PDF_MIME,
  'application/octet-stream',
]);
const ALLOWED_SCREENSHOT_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/octet-stream',
]);
const SCREENSHOT_EXTENSIONS: Record<ScreenshotMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Thrown when the TXID already backs a payment under review or confirmed. */
export const TRANSACTION_ALREADY_SUBMITTED = 'TRANSACTION_ALREADY_SUBMITTED';
export const TRANSACTION_HASH_INVALID = 'TRANSACTION_HASH_INVALID';

export interface IncomingReceipt {
  originalName: string;
  declaredMimeType: string;
  declaredSize: number;
  stream: Readable;
}

interface EvidenceFileData {
  id: string;
  orderId: string;
  originalName: string;
  detectedMimeType: string;
  sizeBytes: bigint;
  sha256: string;
  storageKey: string;
  status: typeof OrderFileStatus.READY;
  isCurrent: false;
}

interface SubmittedAmountInput {
  amount?: string;
  currency?: string;
}

function parseSubmittedAmount(input: SubmittedAmountInput): {
  submittedAmount?: Prisma.Decimal;
  submittedCurrency?: string;
} {
  if (input.amount === undefined && input.currency === undefined) return {};
  if (input.amount === undefined || input.currency === undefined) {
    throw new BadRequestException('Submitted amount and currency are required');
  }
  const currency = input.currency.trim().toUpperCase();
  if (!/^(KGS|USDT)$/.test(currency)) {
    throw new BadRequestException('Submitted currency is not supported');
  }
  let amount: Prisma.Decimal;
  try {
    amount = new Prisma.Decimal(input.amount);
  } catch {
    throw new BadRequestException('Submitted amount is invalid');
  }
  if (!amount.gt(0) || amount.decimalPlaces() > 6) {
    throw new BadRequestException('Submitted amount is invalid');
  }
  return { submittedAmount: amount, submittedCurrency: currency };
}

@Injectable()
export class PaymentsService {
  private readonly maximumReceiptSize: number;
  private readonly receiptRetentionDays?: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly validator: ReceiptValidatorService,
    config: ConfigService<EnvironmentVariables, true>,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(USDT_EVIDENCE_POLICY)
    private readonly usdtPolicy: UsdtEvidencePolicy | null,
  ) {
    this.maximumReceiptSize = config.get('PAYMENT_RECEIPT_MAX_SIZE_BYTES', {
      infer: true,
    });
    this.receiptRetentionDays = config.get('PAYMENT_RECEIPT_RETENTION_DAYS', {
      infer: true,
    });
  }

  async submitBankReceipt(
    user: User,
    invoicePublicId: string,
    receipt: IncomingReceipt,
    submitted: SubmittedAmountInput = {},
    submittedAt = new Date(),
  ) {
    this.assertUploadsConfigured();
    if (extname(receipt.originalName).toLowerCase() !== '.pdf') {
      throw new BadRequestException('Only PDF receipts are supported');
    }
    if (!ALLOWED_RECEIPT_MIME_TYPES.has(receipt.declaredMimeType)) {
      throw new BadRequestException('Unsupported receipt MIME type');
    }
    this.assertDeclaredSize(receipt.declaredSize);
    const amount = parseSubmittedAmount(submitted);
    const invoice = await this.findOwnedActiveInvoice(
      user,
      invoicePublicId,
      PaymentMethod.BANK_CARD,
      submittedAt,
    );
    return this.storeEvidence(
      invoice,
      receipt,
      'receipt',
      async (path) => {
        await this.validator.validateFile(path, this.maximumReceiptSize);
        return PDF_MIME;
      },
      async (transaction, file) => {
        const current = await transaction.invoice.findUnique({
          where: { id: invoice.id },
          include: { order: true },
        });
        this.assertInvoicePayable(
          current,
          user.id,
          PaymentMethod.BANK_CARD,
          submittedAt,
        );
        await transaction.orderFile.create({
          data: {
            ...file,
            originalName: 'receipt.pdf',
            type: OrderFileType.PAYMENT_RECEIPT,
            declaredMimeType: receipt.declaredMimeType,
            deleteAfter: this.retentionDeadline(submittedAt),
          },
        });
        const attempt = await transaction.paymentAttempt.create({
          data: {
            invoiceId: invoice.id,
            method: PaymentMethod.BANK_CARD,
            status: PaymentAttemptStatus.UNDER_REVIEW,
            receiptFileId: file.id,
            submittedAt,
            ...amount,
          },
        });
        await this.enqueueReview(transaction, attempt.id, invoice.id);
        return attempt;
      },
    );
  }

  /** Normalizes a TXID and rejects one already used by a live attempt. */
  async assertTransactionHashAvailable(
    transactionHash: string,
  ): Promise<string> {
    const normalized = normalizeTransactionHash(transactionHash);
    if (!normalized.ok) {
      throw new BadRequestException(TRANSACTION_HASH_INVALID);
    }
    const used = await this.prisma.paymentAttempt.findFirst({
      where: {
        transactionHash: normalized.value,
        status: {
          in: [
            PaymentAttemptStatus.UNDER_REVIEW,
            PaymentAttemptStatus.CONFIRMED,
          ],
        },
      },
      select: { id: true },
    });
    if (used !== null) {
      throw new ConflictException(TRANSACTION_ALREADY_SUBMITTED);
    }
    return normalized.value;
  }

  /**
   * USDT TRC20 evidence: the transaction hash and a transfer screenshot are
   * both required (owner decision 15.11.2026). Without either no attempt is
   * created; the administrator then reviews it manually.
   */
  async submitUsdtPayment(
    user: User,
    invoicePublicId: string,
    transactionHash: string,
    screenshot: IncomingReceipt,
    submitted: SubmittedAmountInput = {},
    submittedAt = new Date(),
  ) {
    if (this.usdtPolicy === null) {
      throw new ServiceUnavailableException(
        'USDT evidence policy is not approved',
      );
    }
    this.assertUploadsConfigured();
    const normalizedHash =
      await this.assertTransactionHashAvailable(transactionHash);
    if (!ALLOWED_SCREENSHOT_MIME_TYPES.has(screenshot.declaredMimeType)) {
      throw new BadRequestException('Unsupported screenshot MIME type');
    }
    this.assertDeclaredSize(screenshot.declaredSize);
    const amount = parseSubmittedAmount(submitted);
    const invoice = await this.findOwnedActiveInvoice(
      user,
      invoicePublicId,
      PaymentMethod.USDT_TRC20,
      submittedAt,
    );
    try {
      return await this.storeEvidence(
        invoice,
        screenshot,
        'screenshot',
        (path) => this.validator.validateImage(path, this.maximumReceiptSize),
        async (transaction, file) => {
          const current = await transaction.invoice.findUnique({
            where: { id: invoice.id },
            include: { order: true },
          });
          this.assertInvoicePayable(
            current,
            user.id,
            PaymentMethod.USDT_TRC20,
            submittedAt,
          );
          const duplicate = await transaction.paymentAttempt.findFirst({
            where: {
              transactionHash: normalizedHash,
              status: {
                in: [
                  PaymentAttemptStatus.UNDER_REVIEW,
                  PaymentAttemptStatus.CONFIRMED,
                ],
              },
            },
            select: { id: true },
          });
          if (duplicate !== null) {
            throw new ConflictException(TRANSACTION_ALREADY_SUBMITTED);
          }
          await transaction.orderFile.create({
            data: {
              ...file,
              type: OrderFileType.PAYMENT_SCREENSHOT,
              declaredMimeType: screenshot.declaredMimeType,
              deleteAfter: this.retentionDeadline(submittedAt),
            },
          });
          const attempt = await transaction.paymentAttempt.create({
            data: {
              invoiceId: invoice.id,
              method: PaymentMethod.USDT_TRC20,
              status: PaymentAttemptStatus.UNDER_REVIEW,
              transactionHash: normalizedHash,
              receiptFileId: file.id,
              submittedAt,
              ...amount,
            },
          });
          await this.enqueueReview(transaction, attempt.id, invoice.id);
          return attempt;
        },
      );
    } catch (error) {
      // The partial unique index on live transaction hashes is the last guard
      // against two parallel submissions of the same TXID.
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(TRANSACTION_ALREADY_SUBMITTED);
      }
      throw error;
    }
  }

  private assertUploadsConfigured(): void {
    if (
      this.maximumReceiptSize === 0 ||
      this.receiptRetentionDays === undefined
    ) {
      throw new ServiceUnavailableException(
        'Receipt uploads are not configured',
      );
    }
  }

  private assertDeclaredSize(size: number): void {
    if (
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > this.maximumReceiptSize
    ) {
      throw new BadRequestException('Receipt size is not allowed');
    }
  }

  private retentionDeadline(submittedAt: Date): Date {
    return new Date(
      submittedAt.getTime() +
        (this.receiptRetentionDays ?? 0) * 24 * 60 * 60 * 1000,
    );
  }

  /**
   * Streams an evidence file to a temp file with a hard size limit, validates
   * it by content, uploads it to storage and runs `persist` in a transaction.
   * The stored object is removed when the transaction fails.
   */
  private async storeEvidence<T>(
    invoice: { orderId: string },
    incoming: IncomingReceipt,
    kind: 'receipt' | 'screenshot',
    validate: (path: string) => Promise<string>,
    persist: (
      transaction: Prisma.TransactionClient,
      file: EvidenceFileData,
    ) => Promise<T>,
  ): Promise<T> {
    const directory = await mkdtemp(join(tmpdir(), `handwrite-${kind}-`));
    const path = join(directory, kind);
    const hash = createHash('sha256');
    let receivedSize = 0;
    const fileId = randomUUID();
    try {
      const limiter = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          receivedSize += chunk.length;
          if (
            receivedSize > this.maximumReceiptSize ||
            receivedSize > incoming.declaredSize
          ) {
            callback(new BadRequestException('Receipt exceeds the size limit'));
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(
        incoming.stream,
        limiter,
        createWriteStream(path, { flags: 'wx' }),
      );
      if (receivedSize !== incoming.declaredSize || receivedSize === 0) {
        throw new BadRequestException('Receipt size does not match metadata');
      }
      const detectedMimeType = await validate(path);
      const extension =
        kind === 'receipt'
          ? 'pdf'
          : SCREENSHOT_EXTENSIONS[detectedMimeType as ScreenshotMimeType];
      const storageKey = `orders/${invoice.orderId}/payments/${fileId}.${extension}`;
      await this.storage.put(
        createReadStream(path),
        storageKey,
        detectedMimeType,
        receivedSize,
      );
      const sha256 = hash.digest('hex');
      try {
        return await this.prisma.$transaction((transaction) =>
          persist(transaction, {
            id: fileId,
            orderId: invoice.orderId,
            originalName: `${kind}.${extension}`,
            detectedMimeType,
            sizeBytes: BigInt(receivedSize),
            sha256,
            storageKey,
            status: OrderFileStatus.READY,
            isCurrent: false,
          }),
        );
      } catch (error) {
        await this.storage.delete(storageKey).catch(() => undefined);
        throw error;
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async openReceiptForAdmin(admin: User, attemptPublicId: string) {
    if (admin.role !== UserRole.ADMIN || admin.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { publicId: attemptPublicId },
      include: { receiptFile: true },
    });
    if (attempt?.receiptFile === null || attempt?.receiptFile === undefined) {
      throw new NotFoundException('Receipt not found');
    }
    if (attempt.receiptFile.status !== OrderFileStatus.READY) {
      throw new ConflictException('Receipt is unavailable');
    }
    return this.storage.openReadStream(attempt.receiptFile.storageKey);
  }

  private async findOwnedActiveInvoice(
    user: User,
    invoicePublicId: string,
    method: PaymentMethod,
    submittedAt: Date,
  ) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { publicId: invoicePublicId },
      include: { order: true },
    });
    this.assertInvoicePayable(invoice, user.id, method, submittedAt);
    return invoice;
  }

  private assertInvoicePayable<
    T extends {
      order: { userId: string };
      status: InvoiceStatus;
      paymentMethod: PaymentMethod | null;
      expiresAt: Date | null;
    },
  >(
    invoice: T | null,
    userId: string,
    method: PaymentMethod,
    submittedAt: Date,
  ): asserts invoice is T {
    if (invoice === null) throw new NotFoundException('Invoice not found');
    if (invoice.order.userId !== userId) {
      throw new ForbiddenException('Invoice access denied');
    }
    if (
      invoice.status !== InvoiceStatus.ISSUED ||
      invoice.paymentMethod !== method ||
      invoice.expiresAt === null ||
      submittedAt > invoice.expiresAt
    ) {
      throw new ConflictException('Invoice is not accepting payments');
    }
  }

  private async enqueueReview(
    transaction: Prisma.TransactionClient,
    attemptId: string,
    invoiceId: string,
  ): Promise<void> {
    await transaction.paymentJob.create({
      data: {
        type: PaymentJobType.SEND_PAYMENT_REVIEW_NOTIFICATION,
        invoiceId,
        paymentAttemptId: attemptId,
        idempotencyKey: `send-payment-review:${attemptId}`,
      },
    });
  }
}
