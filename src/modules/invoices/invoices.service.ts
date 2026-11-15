import { randomUUID } from 'node:crypto';
import {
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
  DocumentAnalysisStatus,
  ExchangeRateConvention,
  InvoiceKind,
  InvoiceStatus,
  OrderActorKind,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentJobType,
  PaymentMethod,
  PriceQuoteStatus,
  PricingAdjustmentStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { checksum } from '../pricing/pricing-rules.js';
import {
  EXCHANGE_RATE_PORT,
  USDT_SETTLEMENT_POLICY,
  assertFreshRate,
  calculateUsdtAmount,
  type ExchangeRatePort,
  type ExchangeRateQuote,
  type UsdtSettlementPolicy,
} from '../payments/exchange-rate/exchange-rate.port.js';
import { PaymentDetailsProvider } from './payment-details.provider.js';
import {
  INVOICE_ISSUE_CONFLICT,
  InvoiceIssueConflictException,
} from './invoice-issue.errors.js';

interface PreparedIssuance {
  paymentDetailsSnapshot: Prisma.InputJsonValue;
  amountUsdt?: Prisma.Decimal;
  rate?: ExchangeRateQuote;
  rounding?: string;
}

export interface CreatePricingAdjustmentInput {
  amountKgs: string;
  reason: string;
  breakdown: Prisma.InputJsonValue;
}

function isRetryableTransactionError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'P2002' || error.code === 'P2034')
  );
}

@Injectable()
export class InvoicesService {
  private readonly paymentWindowSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly details: PaymentDetailsProvider,
    config: ConfigService<EnvironmentVariables, true>,
    @Inject(EXCHANGE_RATE_PORT)
    private readonly exchangeRates: ExchangeRatePort,
    @Inject(USDT_SETTLEMENT_POLICY)
    private readonly usdtPolicy: UsdtSettlementPolicy | null,
  ) {
    this.paymentWindowSeconds = config.get('INVOICE_PAYMENT_WINDOW_SECONDS', {
      infer: true,
    });
  }

  async acceptQuote(
    user: User,
    quotePublicId: string,
    acceptedAt = new Date(),
  ) {
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const quote = await transaction.priceQuote.findUnique({
            where: { publicId: quotePublicId },
            include: {
              order: true,
              invoices: { orderBy: { createdAt: 'asc' }, take: 1 },
              documentAnalysis: { include: { orderFile: true } },
              pricingConfigurationVersion: true,
            },
          });
          if (quote === null)
            throw new NotFoundException('Price quote not found');
          if (quote.order.userId !== user.id) {
            throw new ForbiddenException('Price quote access denied');
          }
          const existingInvoice = quote.invoices[0];
          if (existingInvoice !== undefined) return existingInvoice;
          if (
            quote.status !== PriceQuoteStatus.OFFERED ||
            quote.expiresAt <= acceptedAt ||
            quote.order.status !== OrderStatus.CONFIGURING ||
            quote.order.version !== quote.orderVersion ||
            !quote.documentAnalysis.orderFile.isCurrent ||
            quote.documentAnalysis.status !== DocumentAnalysisStatus.COMPLETED
          ) {
            throw new ConflictException('Price quote is stale or expired');
          }
          const reservation = await transaction.capacityReservation.findFirst({
            where: {
              orderId: quote.orderId,
              status: 'HELD',
              expiresAt: { gt: acceptedAt },
            },
            orderBy: { createdAt: 'desc' },
          });
          if (reservation === null) {
            throw new ConflictException(
              'Capacity reservation is stale or expired',
            );
          }
          const accepted = await transaction.priceQuote.updateMany({
            where: {
              id: quote.id,
              status: PriceQuoteStatus.OFFERED,
              expiresAt: { gt: acceptedAt },
            },
            data: {
              status: PriceQuoteStatus.ACCEPTED,
              acceptedAt,
            },
          });
          if (accepted.count !== 1) {
            throw new ConflictException('Price quote was already changed');
          }
          const snapshotWithoutChecksum = {
            quoteId: quote.id,
            quoteChecksum: quote.checksum,
            amountKgs: quote.totalKgs.toFixed(2),
            currency: quote.pricingConfigurationVersion.currency,
            pricingConfigurationVersionId: quote.pricingConfigurationVersionId,
            pricingConfigurationVersion:
              quote.pricingConfigurationVersion.version,
            tariffVersionId: quote.tariffVersionId,
            orderVersion: quote.orderVersion,
            documentAnalysisId: quote.documentAnalysisId,
            inputs: quote.inputs,
            breakdown: quote.breakdown,
          };
          const priceSnapshot = {
            ...snapshotWithoutChecksum,
            checksum: checksum(snapshotWithoutChecksum),
          };
          const invoice = await transaction.invoice.create({
            data: {
              orderId: quote.orderId,
              quoteId: quote.id,
              obligationKey: `INITIAL:${quote.orderId}`,
              status: InvoiceStatus.DRAFT,
              amountKgs: quote.totalKgs,
              currency: 'KGS',
              priceSnapshot,
            },
          });
          const orderUpdated = await transaction.order.updateMany({
            where: {
              id: quote.orderId,
              status: OrderStatus.CONFIGURING,
              version: quote.orderVersion,
            },
            data: {
              status: OrderStatus.AWAITING_PAYMENT,
              version: { increment: 1 },
            },
          });
          if (orderUpdated.count !== 1) {
            throw new ConflictException('Order was changed');
          }
          await transaction.orderEvent.create({
            data: {
              orderId: quote.orderId,
              type: 'PRICE_QUOTE_ACCEPTED',
              actorKind: OrderActorKind.USER,
              actorUserId: user.id,
              metadata: {
                quoteId: quote.id,
                invoiceId: invoice.id,
                snapshotChecksum: priceSnapshot.checksum,
              },
            },
          });
          return invoice;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (!isRetryableTransactionError(error)) throw error;
      const existing = await this.prisma.invoice.findFirst({
        where: {
          quote: { publicId: quotePublicId, order: { userId: user.id } },
        },
        orderBy: { createdAt: 'asc' },
      });
      if (existing === null) throw error;
      return existing;
    }
  }

  async issueInvoice(
    user: User,
    invoicePublicId: string,
    method: PaymentMethod,
    issuedAt = new Date(),
  ) {
    const existing = await this.prisma.invoice.findUnique({
      where: { publicId: invoicePublicId },
      include: { order: true },
    });
    this.assertOwned(existing, user.id);
    if (
      (existing.status === InvoiceStatus.ISSUED ||
        existing.status === InvoiceStatus.PAID) &&
      existing.paymentMethod === method
    ) {
      return existing;
    }
    if (existing.status !== InvoiceStatus.DRAFT) {
      throw new InvoiceIssueConflictException(INVOICE_ISSUE_CONFLICT.NOT_DRAFT);
    }
    if (!existing.amountKgs.gt(0)) {
      throw new InvoiceIssueConflictException(
        INVOICE_ISSUE_CONFLICT.AMOUNT_INVALID,
      );
    }

    // Fail fast for an unknown method / unapproved policy; the payment
    // details themselves are read inside the issuing transaction below.
    if (
      method !== PaymentMethod.BANK_CARD &&
      method !== PaymentMethod.USDT_TRC20
    ) {
      throw new InvoiceIssueConflictException(
        INVOICE_ISSUE_CONFLICT.METHOD_NOT_SUPPORTED,
      );
    }
    const reservation = await this.prisma.capacityReservation.findFirst({
      where: {
        orderId: existing.orderId,
        status: 'HELD',
        expiresAt: { gt: issuedAt },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing.kind === InvoiceKind.INITIAL && reservation === null) {
      throw new InvoiceIssueConflictException(
        INVOICE_ISSUE_CONFLICT.RESERVATION_EXPIRED,
      );
    }
    const paymentExpiry = new Date(
      issuedAt.getTime() + this.paymentWindowSeconds * 1000,
    );
    const expiresAt =
      reservation === null || reservation.expiresAt > paymentExpiry
        ? paymentExpiry
        : reservation.expiresAt;

    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const invoice = await transaction.invoice.findUnique({
            where: { id: existing.id },
            include: {
              order: true,
              quote: {
                select: {
                  documentAnalysis: {
                    select: {
                      status: true,
                      orderFile: { select: { isCurrent: true } },
                    },
                  },
                },
              },
            },
          });
          this.assertOwned(invoice, user.id);
          if (
            invoice.status === InvoiceStatus.ISSUED &&
            invoice.paymentMethod === method
          ) {
            return invoice;
          }
          // Invariant: no payment details without a COMPLETED analysis of
          // the order's current file behind the invoice.
          const analysis = invoice.quote?.documentAnalysis;
          if (
            invoice.kind === InvoiceKind.INITIAL &&
            (analysis === undefined ||
              analysis.status !== DocumentAnalysisStatus.COMPLETED ||
              !analysis.orderFile.isCurrent)
          ) {
            throw new InvoiceIssueConflictException(
              INVOICE_ISSUE_CONFLICT.DOCUMENT_NOT_ANALYZED,
            );
          }
          if (invoice.status !== InvoiceStatus.DRAFT) {
            throw new InvoiceIssueConflictException(
              INVOICE_ISSUE_CONFLICT.NOT_DRAFT,
            );
          }
          const expectedOrderStatus =
            invoice.kind === InvoiceKind.INITIAL
              ? OrderStatus.AWAITING_PAYMENT
              : OrderStatus.PAID;
          if (invoice.order.status !== expectedOrderStatus) {
            throw new InvoiceIssueConflictException(
              INVOICE_ISSUE_CONFLICT.ORDER_NOT_PAYABLE,
            );
          }
          const conflicting = await transaction.invoice.findFirst({
            where: {
              id: { not: invoice.id },
              obligationKey: invoice.obligationKey,
              status: {
                in: [
                  InvoiceStatus.DRAFT,
                  InvoiceStatus.ISSUED,
                  InvoiceStatus.PAID,
                ],
              },
            },
            select: { id: true },
          });
          if (conflicting !== null) {
            throw new InvoiceIssueConflictException(
              INVOICE_ISSUE_CONFLICT.OBLIGATION_ACTIVE,
            );
          }
          // The ACTIVE payment details are read inside this transaction: an
          // invoice can never be issued with details an admin just disabled.
          const prepared = await this.prepareIssuance(
            transaction,
            invoice,
            method,
            issuedAt,
          );
          const updated = await transaction.invoice.updateMany({
            where: {
              id: invoice.id,
              status: InvoiceStatus.DRAFT,
              version: invoice.version,
            },
            data: {
              status: InvoiceStatus.ISSUED,
              paymentMethod: method,
              paymentDetailsSnapshot: prepared.paymentDetailsSnapshot,
              amountUsdt: prepared.amountUsdt,
              exchangeRate: prepared.rate?.rate,
              exchangeRateConvention:
                prepared.rate === undefined
                  ? undefined
                  : ExchangeRateConvention.KGS_PER_USDT,
              exchangeRateSource: prepared.rate?.source,
              exchangeRateObservedAt: prepared.rate?.observedAt,
              exchangeRateFixedAt:
                prepared.rate === undefined ? undefined : issuedAt,
              exchangeRateRounding: prepared.rounding,
              issuedAt,
              expiresAt,
              version: { increment: 1 },
            },
          });
          if (updated.count !== 1) {
            throw new InvoiceIssueConflictException(
              INVOICE_ISSUE_CONFLICT.VERSION_CONFLICT,
            );
          }
          await Promise.all([
            transaction.paymentJob.create({
              data: {
                type: PaymentJobType.EXPIRE_INVOICE,
                invoiceId: invoice.id,
                idempotencyKey: `expire-invoice:${invoice.id}`,
                availableAt: expiresAt,
              },
            }),
            transaction.orderEvent.create({
              data: {
                orderId: invoice.orderId,
                type: 'INVOICE_ISSUED',
                actorKind: OrderActorKind.USER,
                actorUserId: user.id,
                metadata: {
                  invoiceId: invoice.id,
                  paymentMethod: method,
                  expiresAt: expiresAt.toISOString(),
                },
              },
            }),
          ]);
          return transaction.invoice.findUniqueOrThrow({
            where: { id: invoice.id },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (!isRetryableTransactionError(error)) throw error;
      const concurrent = await this.prisma.invoice.findUnique({
        where: { id: existing.id },
      });
      if (
        concurrent?.status === InvoiceStatus.ISSUED &&
        concurrent.paymentMethod === method
      ) {
        return concurrent;
      }
      throw error;
    }
  }

  /**
   * Checks that an order awaiting payment is backed by a COMPLETED analysis
   * of its current file. When it is not (a race with a document change),
   * the unpaid invoices are cancelled, the accepted quote is superseded and
   * the order returns to CONFIGURING. Returns `false` in that case.
   */
  async ensurePayableDocument(user: User, orderId: string): Promise<boolean> {
    return this.prisma.$transaction(
      async (transaction) => {
        const order = await transaction.order.findUnique({
          where: { id: orderId },
          include: {
            files: {
              where: { isCurrent: true },
              take: 1,
              include: {
                analyses: { orderBy: { version: 'desc' }, take: 1 },
              },
            },
            invoices: {
              where: {
                kind: InvoiceKind.INITIAL,
                status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED] },
              },
              include: {
                quote: { select: { documentAnalysisId: true } },
                paymentAttempts: { select: { id: true }, take: 1 },
              },
            },
          },
        });
        if (order === null) throw new NotFoundException('Order not found');
        if (order.userId !== user.id) {
          throw new ForbiddenException('Order access denied');
        }
        if (order.status !== OrderStatus.AWAITING_PAYMENT) return true;
        const latest = order.files[0]?.analyses[0];
        const healthy =
          latest !== undefined &&
          latest.status === DocumentAnalysisStatus.COMPLETED &&
          order.invoices.every(
            (invoice) => invoice.quote?.documentAnalysisId === latest.id,
          );
        if (healthy) return true;
        // Evidence already submitted: leave it to the administrator.
        if (
          order.invoices.some((invoice) => invoice.paymentAttempts.length > 0)
        ) {
          return true;
        }
        const now = new Date();
        await transaction.invoice.updateMany({
          where: { id: { in: order.invoices.map(({ id }) => id) } },
          data: { status: InvoiceStatus.CANCELLED, cancelledAt: now },
        });
        await transaction.priceQuote.updateMany({
          where: {
            orderId,
            status: {
              in: [
                PriceQuoteStatus.CALCULATED,
                PriceQuoteStatus.REQUIRES_REVIEW,
                PriceQuoteStatus.OFFERED,
                PriceQuoteStatus.ACCEPTED,
              ],
            },
          },
          data: { status: PriceQuoteStatus.SUPERSEDED },
        });
        const updated = await transaction.order.updateMany({
          where: {
            id: orderId,
            status: OrderStatus.AWAITING_PAYMENT,
            version: order.version,
          },
          data: {
            status: OrderStatus.CONFIGURING,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          throw new ConflictException('Order was changed');
        }
        await transaction.orderEvent.create({
          data: {
            orderId,
            type: 'PAYMENT_BLOCKED_DOCUMENT_NOT_ANALYZED',
            actorKind: OrderActorKind.SYSTEM,
            metadata: {
              analysisId: latest?.id ?? null,
              analysisStatus: latest?.status ?? null,
              cancelledInvoiceIds: order.invoices.map(({ id }) => id),
            },
          },
        });
        return false;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async createReplacementDraft(user: User, invoicePublicId: string) {
    return this.prisma.$transaction(
      async (transaction) => {
        const invoice = await transaction.invoice.findUnique({
          where: { publicId: invoicePublicId },
          include: { order: true, replacementInvoices: true },
        });
        this.assertOwned(invoice, user.id);
        const existingReplacement = invoice.replacementInvoices.find(
          (replacement) =>
            replacement.status === InvoiceStatus.DRAFT ||
            replacement.status === InvoiceStatus.ISSUED,
        );
        if (existingReplacement !== undefined) return existingReplacement;
        if (invoice.status !== InvoiceStatus.ISSUED) {
          throw new ConflictException('Only an issued invoice can be replaced');
        }
        const underReview = await transaction.paymentAttempt.count({
          where: {
            invoiceId: invoice.id,
            status: PaymentAttemptStatus.UNDER_REVIEW,
          },
        });
        if (underReview > 0) {
          throw new ConflictException('Payment is already under review');
        }
        const cancelledAt = new Date();
        const cancelled = await transaction.invoice.updateMany({
          where: {
            id: invoice.id,
            status: InvoiceStatus.ISSUED,
            version: invoice.version,
          },
          data: {
            status: InvoiceStatus.CANCELLED,
            cancelledAt,
            version: { increment: 1 },
          },
        });
        if (cancelled.count !== 1) {
          throw new ConflictException('Invoice was already changed');
        }
        const replacement = await transaction.invoice.create({
          data: {
            orderId: invoice.orderId,
            quoteId: invoice.quoteId,
            pricingAdjustmentId: invoice.pricingAdjustmentId,
            kind: invoice.kind,
            obligationKey: invoice.obligationKey,
            replacesInvoiceId: invoice.id,
            amountKgs: invoice.amountKgs,
            currency: invoice.currency,
            priceSnapshot: invoice.priceSnapshot as Prisma.InputJsonValue,
          },
        });
        await transaction.orderEvent.create({
          data: {
            orderId: invoice.orderId,
            type: 'INVOICE_REPLACED',
            actorKind: OrderActorKind.USER,
            actorUserId: user.id,
            metadata: {
              invoiceId: invoice.id,
              replacementInvoiceId: replacement.id,
            },
          },
        });
        return replacement;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async expireInvoice(invoiceId: string, now = new Date()) {
    return this.prisma.$transaction(
      async (transaction) => {
        const invoice = await transaction.invoice.findUnique({
          where: { id: invoiceId },
          include: { paymentAttempts: true },
        });
        if (invoice === null) throw new NotFoundException('Invoice not found');
        if (invoice.status !== InvoiceStatus.ISSUED) return invoice;
        if (invoice.expiresAt === null || invoice.expiresAt > now) {
          throw new ConflictException('Invoice has not expired');
        }
        const expiresAt = invoice.expiresAt;
        const hasTimelyReview = invoice.paymentAttempts.some(
          (attempt) =>
            attempt.status === PaymentAttemptStatus.UNDER_REVIEW &&
            attempt.submittedAt <= expiresAt,
        );
        if (hasTimelyReview) return invoice;
        const expired = await transaction.invoice.updateMany({
          where: {
            id: invoice.id,
            status: InvoiceStatus.ISSUED,
            version: invoice.version,
          },
          data: {
            status: InvoiceStatus.EXPIRED,
            version: { increment: 1 },
          },
        });
        if (expired.count !== 1) {
          return transaction.invoice.findUniqueOrThrow({
            where: { id: invoice.id },
          });
        }
        if (invoice.kind === InvoiceKind.INITIAL) {
          await transaction.order.updateMany({
            where: {
              id: invoice.orderId,
              status: OrderStatus.AWAITING_PAYMENT,
            },
            data: {
              status: OrderStatus.EXPIRED,
              version: { increment: 1 },
            },
          });
        }
        await Promise.all([
          transaction.outboxMessage.create({
            data: {
              eventType: 'invoice.expired.v1',
              aggregateType: 'Invoice',
              aggregateId: invoice.id,
              idempotencyKey: `invoice.expired:${invoice.id}`,
              payload: { invoiceId: invoice.id, orderId: invoice.orderId },
            },
          }),
          transaction.orderEvent.create({
            data: {
              orderId: invoice.orderId,
              type: 'INVOICE_EXPIRED',
              actorKind: OrderActorKind.SYSTEM,
              metadata: { invoiceId: invoice.id },
            },
          }),
        ]);
        return transaction.invoice.findUniqueOrThrow({
          where: { id: invoice.id },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async createPricingAdjustment(
    admin: User,
    orderPublicId: string,
    input: CreatePricingAdjustmentInput,
  ) {
    this.assertAdmin(admin);
    let amountKgs: Prisma.Decimal;
    try {
      amountKgs = new Prisma.Decimal(input.amountKgs);
    } catch {
      throw new ConflictException('Pricing adjustment is invalid');
    }
    const reason = input.reason.trim();
    if (!amountKgs.gt(0) || reason.length === 0 || reason.length > 1000) {
      throw new ConflictException('Pricing adjustment is invalid');
    }
    const adjustmentId = randomUUID();
    return this.prisma.$transaction(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { publicId: orderPublicId },
      });
      if (order === null) throw new NotFoundException('Order not found');
      if (order.status !== OrderStatus.PAID) {
        throw new ConflictException('Surcharge requires a paid order');
      }
      const adjustment = await transaction.pricingAdjustment.create({
        data: {
          id: adjustmentId,
          orderId: order.id,
          obligationKey: `SURCHARGE:${adjustmentId}`,
          amountKgs,
          reason,
          breakdown: input.breakdown,
          approvedByUserId: admin.id,
        },
      });
      await transaction.order.update({
        where: { id: order.id },
        data: { paymentHold: true, version: { increment: 1 } },
      });
      await Promise.all([
        transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'PRICING_ADJUSTMENT_APPROVED',
            entityType: 'PricingAdjustment',
            entityId: adjustment.id,
            metadata: { orderId: order.id },
          },
        }),
        transaction.orderEvent.create({
          data: {
            orderId: order.id,
            type: 'PRICING_ADJUSTMENT_APPROVED',
            actorKind: OrderActorKind.ADMIN,
            actorUserId: admin.id,
            metadata: { adjustmentId: adjustment.id },
          },
        }),
      ]);
      return adjustment;
    });
  }

  async acceptPricingAdjustment(user: User, adjustmentPublicId: string) {
    return this.prisma.$transaction(async (transaction) => {
      const adjustment = await transaction.pricingAdjustment.findUnique({
        where: { publicId: adjustmentPublicId },
        include: { order: true, invoices: true },
      });
      if (adjustment === null)
        throw new NotFoundException('Pricing adjustment not found');
      if (adjustment.order.userId !== user.id) {
        throw new ForbiddenException('Pricing adjustment access denied');
      }
      const existing = adjustment.invoices[0];
      if (existing !== undefined) return existing;
      if (
        adjustment.status !== PricingAdjustmentStatus.APPROVED ||
        adjustment.order.status !== OrderStatus.PAID
      ) {
        throw new ConflictException('Pricing adjustment cannot be accepted');
      }
      const acceptedAt = new Date();
      await transaction.pricingAdjustment.update({
        where: { id: adjustment.id },
        data: {
          status: PricingAdjustmentStatus.ACCEPTED,
          acceptedAt,
        },
      });
      const snapshotWithoutChecksum = {
        pricingAdjustmentId: adjustment.id,
        amountKgs: adjustment.amountKgs.toFixed(2),
        currency: 'KGS',
        reason: adjustment.reason,
        breakdown: adjustment.breakdown,
      };
      const priceSnapshot = {
        ...snapshotWithoutChecksum,
        checksum: checksum(snapshotWithoutChecksum),
      };
      const invoice = await transaction.invoice.create({
        data: {
          orderId: adjustment.orderId,
          pricingAdjustmentId: adjustment.id,
          kind: InvoiceKind.SURCHARGE,
          obligationKey: adjustment.obligationKey,
          amountKgs: adjustment.amountKgs,
          priceSnapshot,
        },
      });
      await transaction.orderEvent.create({
        data: {
          orderId: adjustment.orderId,
          type: 'PRICING_ADJUSTMENT_ACCEPTED',
          actorKind: OrderActorKind.USER,
          actorUserId: user.id,
          metadata: { adjustmentId: adjustment.id, invoiceId: invoice.id },
        },
      });
      return invoice;
    });
  }

  private async prepareIssuance(
    transaction: Prisma.TransactionClient,
    invoice: {
      publicId: string;
      amountKgs: Prisma.Decimal;
    },
    method: PaymentMethod,
    now: Date,
  ): Promise<PreparedIssuance> {
    if (method === PaymentMethod.BANK_CARD) {
      return {
        paymentDetailsSnapshot: (await this.details.getBankCard(
          transaction,
        )) as unknown as Prisma.InputJsonValue,
      };
    }
    if (method !== PaymentMethod.USDT_TRC20) {
      throw new ConflictException('Payment method is not supported');
    }
    if (this.usdtPolicy === null) {
      throw new ServiceUnavailableException(
        'USDT settlement policy is not approved',
      );
    }
    const details = await this.details.getUsdt(transaction);
    let rate: ExchangeRateQuote;
    try {
      rate = await this.exchangeRates.getKgsPerUsdt(now);
    } catch {
      throw new ServiceUnavailableException(
        'USDT exchange rate is unavailable',
      );
    }
    try {
      assertFreshRate(rate, now, this.usdtPolicy.maxRateAgeSeconds);
    } catch {
      throw new ServiceUnavailableException(
        'USDT exchange rate is unavailable',
      );
    }
    const amountUsdt = calculateUsdtAmount(
      invoice.amountKgs,
      rate.rate,
      this.usdtPolicy,
    );
    const rounding = 'UP_TO_6_DECIMALS';
    return {
      amountUsdt,
      rate,
      rounding,
      paymentDetailsSnapshot: {
        ...details,
        invoicePublicId: invoice.publicId,
        amountKgs: invoice.amountKgs.toFixed(2),
        amountUsdt: amountUsdt.toFixed(6),
        exchangeRate: rate.rate.toFixed(8),
        rateConvention: ExchangeRateConvention.KGS_PER_USDT,
        rateSource: rate.source,
        rateObservedAt: rate.observedAt.toISOString(),
        rateFixedAt: now.toISOString(),
        roundingRule: rounding,
      },
    };
  }

  private assertOwned<T extends { order: { userId: string } }>(
    invoice: T | null,
    userId: string,
  ): asserts invoice is T {
    if (invoice === null) throw new NotFoundException('Invoice not found');
    if (invoice.order.userId !== userId) {
      throw new ForbiddenException('Invoice access denied');
    }
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
