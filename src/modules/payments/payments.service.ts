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
import { normalizeTronTransactionHash } from './payment-state.js';
import { ReceiptValidatorService } from './receipt-validator.service.js';

const PDF_MIME = 'application/pdf';
const ALLOWED_RECEIPT_MIME_TYPES = new Set([
  PDF_MIME,
  'application/octet-stream',
]);

export interface IncomingReceipt {
  originalName: string;
  declaredMimeType: string;
  declaredSize: number;
  stream: Readable;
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
    if (
      this.maximumReceiptSize === 0 ||
      this.receiptRetentionDays === undefined
    ) {
      throw new ServiceUnavailableException(
        'Receipt uploads are not configured',
      );
    }
    if (extname(receipt.originalName).toLowerCase() !== '.pdf') {
      throw new BadRequestException('Only PDF receipts are supported');
    }
    if (!ALLOWED_RECEIPT_MIME_TYPES.has(receipt.declaredMimeType)) {
      throw new BadRequestException('Unsupported receipt MIME type');
    }
    if (
      !Number.isSafeInteger(receipt.declaredSize) ||
      receipt.declaredSize <= 0 ||
      receipt.declaredSize > this.maximumReceiptSize
    ) {
      throw new BadRequestException('Receipt size is not allowed');
    }
    const amount = parseSubmittedAmount(submitted);
    const invoice = await this.findOwnedActiveInvoice(
      user,
      invoicePublicId,
      PaymentMethod.BANK_CARD,
      submittedAt,
    );

    const directory = await mkdtemp(join(tmpdir(), 'handwrite-receipt-'));
    const path = join(directory, 'receipt.pdf');
    const hash = createHash('sha256');
    let receivedSize = 0;
    const fileId = randomUUID();
    const storageKey = `orders/${invoice.orderId}/payments/${fileId}.pdf`;
    try {
      const limiter = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          receivedSize += chunk.length;
          if (
            receivedSize > this.maximumReceiptSize ||
            receivedSize > receipt.declaredSize
          ) {
            callback(new BadRequestException('Receipt exceeds the size limit'));
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(
        receipt.stream,
        limiter,
        createWriteStream(path, { flags: 'wx' }),
      );
      if (receivedSize !== receipt.declaredSize || receivedSize === 0) {
        throw new BadRequestException('Receipt size does not match metadata');
      }
      await this.validator.validateFile(path, this.maximumReceiptSize);
      await this.storage.put(
        createReadStream(path),
        storageKey,
        PDF_MIME,
        receivedSize,
      );
      try {
        return await this.prisma.$transaction(async (transaction) => {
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
          const deleteAfter = new Date(
            submittedAt.getTime() +
              this.receiptRetentionDays! * 24 * 60 * 60 * 1000,
          );
          await transaction.orderFile.create({
            data: {
              id: fileId,
              orderId: invoice.orderId,
              type: OrderFileType.PAYMENT_RECEIPT,
              originalName: 'receipt.pdf',
              declaredMimeType: receipt.declaredMimeType,
              detectedMimeType: PDF_MIME,
              sizeBytes: BigInt(receivedSize),
              sha256: hash.digest('hex'),
              storageKey,
              status: OrderFileStatus.READY,
              isCurrent: false,
              deleteAfter,
            },
          });
          const attempt = await transaction.paymentAttempt.create({
            data: {
              invoiceId: invoice.id,
              method: PaymentMethod.BANK_CARD,
              status: PaymentAttemptStatus.UNDER_REVIEW,
              receiptFileId: fileId,
              submittedAt,
              ...amount,
            },
          });
          await this.enqueueReview(transaction, attempt.id, invoice.id);
          return attempt;
        });
      } catch (error) {
        await this.storage.delete(storageKey).catch(() => undefined);
        throw error;
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async submitUsdtTransaction(
    user: User,
    invoicePublicId: string,
    transactionHash: string,
    submitted: SubmittedAmountInput = {},
    submittedAt = new Date(),
  ) {
    if (this.usdtPolicy === null) {
      throw new ServiceUnavailableException(
        'USDT evidence policy is not approved',
      );
    }
    const normalizedHash = normalizeTronTransactionHash(transactionHash);
    const amount = parseSubmittedAmount(submitted);
    const invoice = await this.findOwnedActiveInvoice(
      user,
      invoicePublicId,
      PaymentMethod.USDT_TRC20,
      submittedAt,
    );
    return this.prisma.$transaction(async (transaction) => {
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
      const attempt = await transaction.paymentAttempt.create({
        data: {
          invoiceId: invoice.id,
          method: PaymentMethod.USDT_TRC20,
          status: PaymentAttemptStatus.UNDER_REVIEW,
          transactionHash: normalizedHash,
          submittedAt,
          ...amount,
        },
      });
      await this.enqueueReview(transaction, attempt.id, invoice.id);
      return attempt;
    });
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
    await Promise.all([
      transaction.paymentJob.create({
        data: {
          type: PaymentJobType.SEND_PAYMENT_REVIEW_NOTIFICATION,
          invoiceId,
          paymentAttemptId: attemptId,
          idempotencyKey: `send-payment-review:${attemptId}`,
        },
      }),
      transaction.outboxMessage.create({
        data: {
          eventType: 'payment.submitted.v1',
          aggregateType: 'PaymentAttempt',
          aggregateId: attemptId,
          idempotencyKey: `payment.submitted:${attemptId}`,
          payload: { attemptId, invoiceId },
        },
      }),
    ]);
  }
}
