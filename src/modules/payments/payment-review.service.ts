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
  PaymentAttemptStatus,
  PaymentJobStatus,
  PaymentJobType,
  PaymentRejectionReason,
  PricingAdjustmentStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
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

@Injectable()
export class PaymentReviewService {
  constructor(private readonly prisma: PrismaService) {}

  async confirm(admin: User, attemptPublicId: string, reviewedAt = new Date()) {
    this.assertAdmin(admin);
    return this.prisma.$transaction(
      async (transaction) => {
        const attempt = await transaction.paymentAttempt.findUnique({
          where: { publicId: attemptPublicId },
          include: { invoice: { include: { order: true } } },
        });
        if (attempt === null)
          throw new NotFoundException('Payment attempt not found');
        if (attempt.invoice.order.userId === admin.id) {
          throw new ForbiddenException('Own payment cannot be reviewed');
        }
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
            rejectionReasonCode:
              PaymentRejectionReason.TRANSACTION_ALREADY_USED,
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
            const reservation = await transaction.capacityReservation.findFirst(
              {
                where: {
                  orderId: attempt.invoice.orderId,
                  status: 'HELD',
                  expiresAt: { gte: attempt.submittedAt },
                },
                orderBy: { createdAt: 'desc' },
              },
            );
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
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async reject(
    admin: User,
    attemptPublicId: string,
    reason: PaymentRejectionReason,
    message?: string,
    reviewedAt = new Date(),
  ) {
    this.assertAdmin(admin);
    const rejectionMessage = validateRejectionMessage(reason, message);
    return this.prisma.$transaction(
      async (transaction) => {
        const attempt = await transaction.paymentAttempt.findUnique({
          where: { publicId: attemptPublicId },
          include: { invoice: { include: { order: true } } },
        });
        if (attempt === null)
          throw new NotFoundException('Payment attempt not found');
        if (attempt.invoice.order.userId === admin.id) {
          throw new ForbiddenException('Own payment cannot be reviewed');
        }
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
              metadata: { invoiceId: attempt.invoiceId, reason },
            },
          }),
          transaction.outboxMessage.create({
            data: {
              eventType: 'payment.rejected.v1',
              aggregateType: 'PaymentAttempt',
              aggregateId: attempt.id,
              idempotencyKey: `payment.rejected:${attempt.id}`,
              payload: { attemptId: attempt.id, invoiceId: attempt.invoiceId },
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
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
