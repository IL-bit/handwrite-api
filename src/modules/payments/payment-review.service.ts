import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  InvoiceStatus,
  OrderActorKind,
  OrderStatus,
  PaymentMethod,
  PaymentAttemptStatus,
  PaymentJobStatus,
  PaymentJobType,
  PaymentRejectionReason,
  PricingAdjustmentStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import {
  HANDWRITING_SETUP_PAID_EVENT,
  handwritingSetupProfileIds,
} from '../handwriting/handwriting-setup-line.js';
import { PrismaService } from '../../database/prisma.service.js';

function validateRejectionMessage(
  reason: PaymentRejectionReason,
  message?: string,
): string | null {
  const normalized = message?.trim() ?? '';
  if (normalized.length > 500) {
    throw new ConflictException('Rejection message is too long');
  }
  if (reason === PaymentRejectionReason.OTHER && normalized.length === 0) {
    throw new ConflictException('A rejection message is required');
  }
  return normalized.length === 0 ? null : normalized;
}

/**
 * Machine code for the four-eyes rule: an administrator reviewing a payment
 * for an order placed from their own account without an explicit opt-in.
 */
export const PAYMENT_SELF_REVIEW_FORBIDDEN = 'PAYMENT_SELF_REVIEW_FORBIDDEN';

export interface PaymentReviewOptions {
  /**
   * Explicit opt-in to review a payment of an order the reviewer placed
   * themselves. Only the bot passes it, after a second confirmation and only
   * when `PAYMENT_SELF_REVIEW_POLICY=ALLOW_WITH_CONFIRMATION`.
   */
  allowSelfReview?: boolean;
  reviewedAt?: Date;
}

/** Throws unless the reviewer is someone else or self-review is opted in. */
function assertReviewAllowed(
  orderUserId: string,
  admin: User,
  options: PaymentReviewOptions,
): boolean {
  const selfReview = orderUserId === admin.id;
  if (selfReview && options.allowSelfReview !== true) {
    throw new ForbiddenException(PAYMENT_SELF_REVIEW_FORBIDDEN);
  }
  return selfReview;
}

function isRetryableTransactionError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'P2034' || error.code === 'P2028')
  );
}

@Injectable()
export class PaymentReviewService {
  constructor(private readonly prisma: PrismaService) {}

  async confirm(
    admin: User,
    attemptPublicId: string,
    options: PaymentReviewOptions = {},
  ) {
    this.assertAdmin(admin);
    const reviewedAt = options.reviewedAt ?? new Date();
    return this.runSerializable(async (transaction) => {
      const attempt = await transaction.paymentAttempt.findUnique({
        where: { publicId: attemptPublicId },
        include: { invoice: { include: { order: true } } },
      });
      if (attempt === null)
        throw new NotFoundException('Payment attempt not found');
      const selfReview = assertReviewAllowed(
        attempt.invoice.order.userId,
        admin,
        options,
      );
      if (attempt.status === PaymentAttemptStatus.CONFIRMED) return attempt;
      if (
        attempt.status !== PaymentAttemptStatus.UNDER_REVIEW ||
        attempt.invoice.status !== InvoiceStatus.ISSUED
      ) {
        throw new ConflictException('Payment cannot be confirmed');
      }
      if (attempt.method !== attempt.invoice.paymentMethod) {
        throw new ConflictException('Payment method does not match invoice');
      }

      const confirmed = await transaction.paymentAttempt.updateMany({
        where: {
          id: attempt.id,
          status: PaymentAttemptStatus.UNDER_REVIEW,
          version: attempt.version,
        },
        data: {
          status: PaymentAttemptStatus.CONFIRMED,
          reviewedByUserId: admin.id,
          reviewedAt,
          version: { increment: 1 },
        },
      });
      if (confirmed.count !== 1) {
        throw new ConflictException('Payment attempt was already reviewed');
      }
      const paid = await transaction.invoice.updateMany({
        where: {
          id: attempt.invoiceId,
          status: InvoiceStatus.ISSUED,
          version: attempt.invoice.version,
        },
        data: {
          status: InvoiceStatus.PAID,
          paidAt: reviewedAt,
          version: { increment: 1 },
        },
      });
      if (paid.count !== 1) {
        throw new ConflictException('Invoice was already changed');
      }
      await transaction.paymentAttempt.updateMany({
        where: {
          invoiceId: attempt.invoiceId,
          id: { not: attempt.id },
          status: PaymentAttemptStatus.UNDER_REVIEW,
        },
        data: {
          status: PaymentAttemptStatus.REJECTED,
          reviewedByUserId: admin.id,
          reviewedAt,
          rejectionReasonCode: PaymentRejectionReason.TRANSACTION_ALREADY_USED,
          version: { increment: 1 },
        },
      });

      const [invoices, adjustments] = await Promise.all([
        transaction.invoice.findMany({
          where: { orderId: attempt.invoice.orderId },
          select: { obligationKey: true, status: true },
        }),
        transaction.pricingAdjustment.findMany({
          where: {
            orderId: attempt.invoice.orderId,
            status: { not: PricingAdjustmentStatus.CANCELLED },
          },
          include: { invoices: { select: { status: true } } },
        }),
      ]);
      const obligations = new Map<string, boolean>();
      for (const invoice of invoices) {
        obligations.set(
          invoice.obligationKey,
          (obligations.get(invoice.obligationKey) ?? false) ||
            invoice.status === InvoiceStatus.PAID,
        );
      }
      const allInvoiceObligationsPaid = [...obligations.values()].every(
        Boolean,
      );
      const allAdjustmentsPaid = adjustments.every((adjustment) =>
        adjustment.invoices.some(
          (invoice) => invoice.status === InvoiceStatus.PAID,
        ),
      );
      const fullyPaid = allInvoiceObligationsPaid && allAdjustmentsPaid;
      if (fullyPaid) {
        if (attempt.invoice.order.status === OrderStatus.AWAITING_PAYMENT) {
          const reservation = await transaction.capacityReservation.findFirst({
            where: {
              orderId: attempt.invoice.orderId,
              status: 'HELD',
              expiresAt: { gte: attempt.submittedAt },
            },
            orderBy: { createdAt: 'desc' },
          });
          if (reservation === null) {
            throw new ConflictException(
              'Capacity reservation expired before payment',
            );
          }
          await transaction.capacityReservation.update({
            where: { id: reservation.id },
            data: { status: 'CONSUMED' },
          });
        }
        if (attempt.invoice.order.status === OrderStatus.AWAITING_PAYMENT) {
          await transaction.order.updateMany({
            where: {
              id: attempt.invoice.orderId,
              status: OrderStatus.AWAITING_PAYMENT,
            },
            data: {
              status:
                attempt.invoice.order.productionHoldReason ===
                'HANDWRITING_NOT_READY'
                  ? OrderStatus.WAITING_FOR_HANDWRITING
                  : OrderStatus.PAID,
              paymentHold: false,
              version: { increment: 1 },
            },
          });
        } else if (
          attempt.invoice.order.status === OrderStatus.PAID ||
          attempt.invoice.order.status ===
            OrderStatus.WAITING_FOR_HANDWRITING ||
          attempt.invoice.order.status === OrderStatus.QUEUED ||
          attempt.invoice.order.status === OrderStatus.IN_PRODUCTION ||
          attempt.invoice.order.status === OrderStatus.READY
        ) {
          await transaction.order.update({
            where: { id: attempt.invoice.orderId },
            data: {
              paymentHold: false,
              version: { increment: 1 },
            },
          });
        }
      }

      await Promise.all([
        transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'PAYMENT_CONFIRMED',
            entityType: 'PaymentAttempt',
            entityId: attempt.id,
            metadata: {
              invoiceId: attempt.invoiceId,
              orderId: attempt.invoice.orderId,
              ...(selfReview ? { selfReview: true } : {}),
            },
          },
        }),
        transaction.orderEvent.create({
          data: {
            orderId: attempt.invoice.orderId,
            type: 'PAYMENT_CONFIRMED',
            actorKind: OrderActorKind.ADMIN,
            actorUserId: admin.id,
            metadata: {
              attemptId: attempt.id,
              invoiceId: attempt.invoiceId,
              fullyPaid,
            },
          },
        }),
        transaction.outboxMessage.create({
          data: {
            eventType: 'payment.confirmed.v1',
            aggregateType: 'PaymentAttempt',
            aggregateId: attempt.id,
            idempotencyKey: `payment.confirmed:${attempt.id}`,
            payload: {
              attemptId: attempt.id,
              invoiceId: attempt.invoiceId,
              orderId: attempt.invoice.orderId,
            },
          },
        }),
        // Setup of a custom handwriting is paid → unlock SFF generation.
        ...(handwritingSetupProfileIds(attempt.invoice.priceSnapshot).length > 0
          ? [
              transaction.outboxMessage.create({
                data: {
                  eventType: HANDWRITING_SETUP_PAID_EVENT,
                  aggregateType: 'Invoice',
                  aggregateId: attempt.invoiceId,
                  idempotencyKey: `handwriting.setup-paid:${attempt.invoiceId}`,
                  payload: {
                    invoiceId: attempt.invoiceId,
                    orderId: attempt.invoice.orderId,
                    reviewedByUserId: admin.id,
                  },
                },
              }),
            ]
          : []),
        transaction.paymentJob.create({
          data: {
            type: PaymentJobType.SEND_PAYMENT_RESULT_NOTIFICATION,
            invoiceId: attempt.invoiceId,
            paymentAttemptId: attempt.id,
            idempotencyKey: `send-payment-result:${attempt.id}:confirmed`,
          },
        }),
      ]);
      return transaction.paymentAttempt.findUniqueOrThrow({
        where: { id: attempt.id },
      });
    });
  }

  /**
   * An administrator's own order goes to production without a payment
   * (test and internal orders). The initial invoice is closed as PAID with
   * a zero-payment audit trail and the same `payment.confirmed.v1` event as
   * a confirmed receipt, so production and the automatic compilation start
   * exactly as after a real payment. Client orders are never waived here.
   */
  async waiveOwnOrderPayment(admin: User, orderId: string) {
    this.assertAdmin(admin);
    const waivedAt = new Date();
    return this.runSerializable(async (transaction) => {
      const order = await transaction.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          userId: true,
          status: true,
          productionHoldReason: true,
        },
      });
      if (order === null) throw new NotFoundException('Order not found');
      if (order.userId !== admin.id) {
        throw new ForbiddenException('Only an own order can skip payment');
      }
      if (order.status !== OrderStatus.AWAITING_PAYMENT) {
        throw new ConflictException('Order is not awaiting payment');
      }
      const invoice = await transaction.invoice.findFirst({
        where: {
          orderId,
          kind: 'INITIAL',
          status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED] },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (invoice === null) {
        throw new ConflictException('No open invoice to waive');
      }
      // The database allows only DRAFT → ISSUED → PAID (trigger
      // protect_invoice_snapshot): a draft is issued first, without
      // payment details, and closed in the same transaction.
      let version = invoice.version;
      if (invoice.status === InvoiceStatus.DRAFT) {
        const issued = await transaction.invoice.updateMany({
          where: {
            id: invoice.id,
            status: InvoiceStatus.DRAFT,
            version,
          },
          data: {
            status: InvoiceStatus.ISSUED,
            paymentMethod: PaymentMethod.BANK_CARD,
            // not real details: a marker that no transfer was requested
            paymentDetailsSnapshot: {
              method: PaymentMethod.BANK_CARD,
              waivedByAdmin: true,
              clientNote: 'Оплата не требуется: заказ администратора',
            },
            issuedAt: waivedAt,
            expiresAt: new Date(waivedAt.getTime() + 60 * 60 * 1_000),
            version: { increment: 1 },
          },
        });
        if (issued.count !== 1) {
          throw new ConflictException('Invoice was already changed');
        }
        version += 1;
      }
      const paid = await transaction.invoice.updateMany({
        where: { id: invoice.id, status: InvoiceStatus.ISSUED, version },
        data: {
          status: InvoiceStatus.PAID,
          paidAt: waivedAt,
          version: { increment: 1 },
        },
      });
      if (paid.count !== 1) {
        throw new ConflictException('Invoice was already changed');
      }
      // pending receipts of this invoice are no longer needed
      await transaction.paymentAttempt.updateMany({
        where: {
          invoiceId: invoice.id,
          status: {
            in: [
              PaymentAttemptStatus.SUBMITTED,
              PaymentAttemptStatus.UNDER_REVIEW,
            ],
          },
        },
        data: {
          status: PaymentAttemptStatus.REJECTED,
          reviewedByUserId: admin.id,
          reviewedAt: waivedAt,
          rejectionReasonCode: PaymentRejectionReason.OTHER,
          rejectionMessage: 'Оплата не требуется: заказ администратора',
          version: { increment: 1 },
        },
      });
      await transaction.capacityReservation.updateMany({
        where: { orderId, status: 'HELD' },
        data: { status: 'CONSUMED' },
      });
      await transaction.order.update({
        where: { id: orderId },
        data: {
          status:
            order.productionHoldReason === 'HANDWRITING_NOT_READY'
              ? OrderStatus.WAITING_FOR_HANDWRITING
              : OrderStatus.PAID,
          paymentHold: false,
          version: { increment: 1 },
        },
      });
      await Promise.all([
        transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'PAYMENT_WAIVED_OWN_ORDER',
            entityType: 'Invoice',
            entityId: invoice.id,
            metadata: {
              orderId,
              amountKgs: invoice.amountKgs.toString(),
            },
          },
        }),
        transaction.orderEvent.create({
          data: {
            orderId,
            type: 'PAYMENT_WAIVED',
            actorKind: OrderActorKind.ADMIN,
            actorUserId: admin.id,
            idempotencyKey: `payment.waived:${invoice.id}`,
            metadata: { invoiceId: invoice.id },
          },
        }),
        transaction.outboxMessage.create({
          data: {
            eventType: 'payment.confirmed.v1',
            aggregateType: 'Invoice',
            aggregateId: invoice.id,
            idempotencyKey: `payment.waived:${invoice.id}`,
            payload: { invoiceId: invoice.id, orderId, waived: true },
          },
        }),
        ...(handwritingSetupProfileIds(invoice.priceSnapshot).length > 0
          ? [
              transaction.outboxMessage.create({
                data: {
                  eventType: HANDWRITING_SETUP_PAID_EVENT,
                  aggregateType: 'Invoice',
                  aggregateId: invoice.id,
                  idempotencyKey: `handwriting.setup-paid:${invoice.id}`,
                  payload: {
                    invoiceId: invoice.id,
                    orderId,
                    reviewedByUserId: admin.id,
                  },
                },
              }),
            ]
          : []),
      ]);
      return transaction.order.findUniqueOrThrow({
        where: { id: orderId },
        select: { id: true, publicId: true, status: true },
      });
    });
  }

  async reject(
    admin: User,
    attemptPublicId: string,
    reason: PaymentRejectionReason,
    message?: string,
    options: PaymentReviewOptions = {},
  ) {
    this.assertAdmin(admin);
    const reviewedAt = options.reviewedAt ?? new Date();
    const rejectionMessage = validateRejectionMessage(reason, message);
    return this.runSerializable(async (transaction) => {
      const attempt = await transaction.paymentAttempt.findUnique({
        where: { publicId: attemptPublicId },
        include: { invoice: { include: { order: true } } },
      });
      if (attempt === null)
        throw new NotFoundException('Payment attempt not found');
      const selfReview = assertReviewAllowed(
        attempt.invoice.order.userId,
        admin,
        options,
      );
      if (attempt.status === PaymentAttemptStatus.REJECTED) return attempt;
      if (attempt.status !== PaymentAttemptStatus.UNDER_REVIEW) {
        throw new ConflictException('Payment cannot be rejected');
      }
      const rejected = await transaction.paymentAttempt.updateMany({
        where: {
          id: attempt.id,
          status: PaymentAttemptStatus.UNDER_REVIEW,
          version: attempt.version,
        },
        data: {
          status: PaymentAttemptStatus.REJECTED,
          reviewedByUserId: admin.id,
          reviewedAt,
          rejectionReasonCode: reason,
          rejectionMessage,
          version: { increment: 1 },
        },
      });
      if (rejected.count !== 1) {
        throw new ConflictException('Payment attempt was already reviewed');
      }
      if (
        attempt.invoice.status === InvoiceStatus.ISSUED &&
        attempt.invoice.expiresAt !== null &&
        attempt.invoice.expiresAt <= reviewedAt
      ) {
        await transaction.paymentJob.updateMany({
          where: {
            invoiceId: attempt.invoiceId,
            type: PaymentJobType.EXPIRE_INVOICE,
          },
          data: {
            status: PaymentJobStatus.PENDING,
            availableAt: reviewedAt,
            lockedAt: null,
          },
        });
      }
      await Promise.all([
        transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'PAYMENT_REJECTED',
            entityType: 'PaymentAttempt',
            entityId: attempt.id,
            metadata: {
              invoiceId: attempt.invoiceId,
              reason,
              ...(selfReview ? { selfReview: true } : {}),
            },
          },
        }),
        transaction.paymentJob.create({
          data: {
            type: PaymentJobType.SEND_PAYMENT_RESULT_NOTIFICATION,
            invoiceId: attempt.invoiceId,
            paymentAttemptId: attempt.id,
            idempotencyKey: `send-payment-result:${attempt.id}:rejected`,
          },
        }),
      ]);
      return transaction.paymentAttempt.findUniqueOrThrow({
        where: { id: attempt.id },
      });
    });
  }

  private async runSerializable<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.prisma.$transaction(operation, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          maxWait: 15_000,
          timeout: 30_000,
        });
      } catch (error) {
        if (attempt === maxAttempts || !isRetryableTransactionError(error)) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, attempt * 50));
      }
    }
    throw new Error('Serializable transaction retry exhausted');
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
