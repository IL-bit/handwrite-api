import type { Prisma } from '../../generated/prisma/client.js';

/** Quotes and draft invoices of an order whose parameters changed. */
export async function invalidateOrderPricing(
  transaction: Prisma.TransactionClient,
  orderId: string,
): Promise<void> {
  const now = new Date();
  await transaction.priceQuote.updateMany({
    where: {
      orderId,
      status: { in: ['CALCULATED', 'REQUIRES_REVIEW', 'OFFERED'] },
    },
    data: { status: 'SUPERSEDED' },
  });
  await transaction.invoice.updateMany({
    where: { orderId, status: 'DRAFT' },
    data: { status: 'CANCELLED', cancelledAt: now },
  });
}

/** Held production time of an order whose parameters changed. */
export async function invalidateOrderCapacity(
  transaction: Prisma.TransactionClient,
  orderId: string,
): Promise<void> {
  await transaction.capacityReservation.updateMany({
    where: { orderId, status: 'HELD' },
    data: { status: 'RELEASED' },
  });
  await transaction.capacityReviewRequest.updateMany({
    where: { orderId, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
}
