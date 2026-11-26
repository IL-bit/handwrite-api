import { jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { PaymentReviewService } from './payment-review.service.js';

const admin = {
  id: 'admin-1',
  role: 'ADMIN',
  isBlocked: false,
} as unknown as User;

function setup(invoiceStatus: 'DRAFT' | 'ISSUED', orderUserId = 'admin-1') {
  const invoiceUpdates: Array<Record<string, unknown>> = [];
  const outbox: Array<Record<string, unknown>> = [];
  const transaction = {
    order: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: 'order-1',
          userId: orderUserId,
          status: 'AWAITING_PAYMENT',
          productionHoldReason: null,
        }),
      ),
      update: jest.fn(() => Promise.resolve({})),
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({ id: 'order-1', publicId: 'p-1', status: 'PAID' }),
      ),
    },
    invoice: {
      findFirst: jest.fn(() =>
        Promise.resolve({
          id: 'invoice-1',
          status: invoiceStatus,
          version: 3,
          paymentMethod: invoiceStatus === 'DRAFT' ? null : 'USDT_TRC20',
          issuedAt: invoiceStatus === 'DRAFT' ? null : new Date(),
          amountKgs: new Prisma.Decimal(525),
          priceSnapshot: {},
        }),
      ),
      updateMany: jest.fn((args: Record<string, unknown>) => {
        invoiceUpdates.push(args);
        return Promise.resolve({ count: 1 });
      }),
    },
    paymentAttempt: { updateMany: jest.fn(() => Promise.resolve({})) },
    capacityReservation: { updateMany: jest.fn(() => Promise.resolve({})) },
    adminAuditEvent: { create: jest.fn(() => Promise.resolve({})) },
    orderEvent: { create: jest.fn(() => Promise.resolve({})) },
    outboxMessage: {
      create: jest.fn((args: Record<string, unknown>) => {
        outbox.push(args);
        return Promise.resolve({});
      }),
    },
  };
  const prisma = {
    $transaction: (run: (client: typeof transaction) => unknown) =>
      Promise.resolve(run(transaction)),
  } as unknown as PrismaService;
  return {
    service: new PaymentReviewService(prisma),
    invoiceUpdates,
    outbox,
    transaction,
  };
}

describe('PaymentReviewService.waiveOwnOrderPayment', () => {
  it('issues a draft invoice before paying it (DB allows DRAFT → ISSUED → PAID only)', async () => {
    const { service, invoiceUpdates, outbox } = setup('DRAFT');
    await service.waiveOwnOrderPayment(admin, 'order-1');
    expect(invoiceUpdates.map((update) => update.data)).toEqual([
      expect.objectContaining({
        status: 'ISSUED',
        paymentMethod: 'BANK_CARD',
        paymentDetailsSnapshot: expect.objectContaining({
          waivedByAdmin: true,
        }),
        issuedAt: expect.any(Date),
        expiresAt: expect.any(Date),
      }),
      expect.objectContaining({ status: 'PAID', paidAt: expect.any(Date) }),
    ]);
    const issued = invoiceUpdates[0]!.data as {
      issuedAt: Date;
      expiresAt: Date;
    };
    expect(issued.expiresAt.getTime()).toBeGreaterThan(
      issued.issuedAt.getTime(),
    );
    expect(invoiceUpdates[1]!.where).toMatchObject({
      status: 'ISSUED',
      version: 4,
    });
    // production starts exactly as after a confirmed payment
    expect(outbox).toContainEqual(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'payment.confirmed.v1' }),
      }),
    );
  });

  it('pays an already issued invoice in one step, keeping its snapshot', async () => {
    const { service, invoiceUpdates } = setup('ISSUED');
    await service.waiveOwnOrderPayment(admin, 'order-1');
    expect(invoiceUpdates).toHaveLength(1);
    expect(invoiceUpdates[0]!.data).toEqual({
      status: 'PAID',
      paidAt: expect.any(Date),
      version: { increment: 1 },
    });
  });

  it('never waives a client order', async () => {
    const { service, invoiceUpdates } = setup('ISSUED', 'client-1');
    await expect(
      service.waiveOwnOrderPayment(admin, 'order-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(invoiceUpdates).toHaveLength(0);
  });
});
