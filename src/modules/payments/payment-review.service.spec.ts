import { ForbiddenException } from '@nestjs/common';
import { jest } from '@jest/globals';
import {
  PaymentRejectionReason,
  UserRole,
} from '../../generated/prisma/enums.js';
import {
  PAYMENT_SELF_REVIEW_FORBIDDEN,
  PaymentReviewService,
} from './payment-review.service.js';

const ADMIN_ID = 'admin-user';
const CLIENT_ID = 'client-user';

function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

function user(id: string, role: UserRole) {
  return {
    id,
    telegramId: 1n,
    role,
    isBlocked: false,
  } as never;
}

function harness(orderUserId: string, priceSnapshot: unknown = {}) {
  const attempt = {
    id: 'attempt-1',
    publicId: 'attempt-public',
    status: 'UNDER_REVIEW',
    version: 1,
    method: 'BANK_CARD',
    invoiceId: 'invoice-1',
    submittedAt: new Date('2026-11-16T10:00:00Z'),
    invoice: {
      id: 'invoice-1',
      status: 'ISSUED',
      version: 1,
      paymentMethod: 'BANK_CARD',
      orderId: 'order-1',
      expiresAt: new Date('2026-11-16T11:00:00Z'),
      priceSnapshot,
      order: {
        id: 'order-1',
        userId: orderUserId,
        status: 'AWAITING_PAYMENT',
        productionHoldReason: null,
      },
    },
  };
  const state = { attemptStatus: 'UNDER_REVIEW', invoiceStatus: 'ISSUED' };
  const audit = asyncFn((args: { data: Record<string, unknown> }) => args);
  const tx = {
    paymentAttempt: {
      findUnique: asyncFn(() => ({ ...attempt, status: state.attemptStatus })),
      updateMany: asyncFn((args: { data: { status?: string } }) => {
        if (args.data.status === 'CONFIRMED' || args.data.status === 'REJECTED')
          if (state.attemptStatus === 'UNDER_REVIEW')
            state.attemptStatus = args.data.status;
        return { count: 1 };
      }),
      findUniqueOrThrow: asyncFn(() => ({
        ...attempt,
        status: state.attemptStatus,
      })),
    },
    invoice: {
      updateMany: asyncFn(() => {
        state.invoiceStatus = 'PAID';
        return { count: 1 };
      }),
      findMany: asyncFn(() => [
        { obligationKey: 'base', status: state.invoiceStatus },
      ]),
    },
    pricingAdjustment: { findMany: asyncFn(() => []) },
    capacityReservation: {
      findFirst: asyncFn(() => ({ id: 'reservation-1' })),
      update: asyncFn(() => ({})),
    },
    order: {
      updateMany: asyncFn(() => ({ count: 1 })),
      update: asyncFn(() => ({})),
    },
    adminAuditEvent: { create: audit },
    orderEvent: { create: asyncFn(() => ({})) },
    outboxMessage: { create: asyncFn(() => ({})) },
    paymentJob: {
      create: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 0 })),
    },
  };
  const prisma = {
    $transaction: jest.fn((operation: (client: typeof tx) => unknown) =>
      Promise.resolve(operation(tx)),
    ),
  };
  const service = new PaymentReviewService(prisma as never);
  return { service, state, tx, audit, prisma };
}

function auditMetadata(audit: ReturnType<typeof harness>['audit']) {
  const call = audit.mock.calls[0]?.[0] as
    { data: { metadata: Record<string, unknown> } } | undefined;
  return call?.data.metadata;
}

describe('PaymentReviewService self-review policy', () => {
  const admin = user(ADMIN_ID, UserRole.ADMIN);

  it.each([
    [
      'confirm',
      (s: PaymentReviewService) => s.confirm(admin, 'attempt-public'),
    ],
    [
      'reject',
      (s: PaymentReviewService) =>
        s.reject(
          admin,
          'attempt-public',
          PaymentRejectionReason.AMOUNT_MISMATCH,
        ),
    ],
  ])(
    '%s of an own payment without allowSelfReview is refused with a code',
    async (_name, run) => {
      const h = harness(ADMIN_ID);
      const error = await run(h.service).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as Error).message).toBe(PAYMENT_SELF_REVIEW_FORBIDDEN);
      expect(h.tx.paymentAttempt.updateMany).not.toHaveBeenCalled();
      expect(h.audit).not.toHaveBeenCalled();
    },
  );

  it('confirms an own payment with allowSelfReview and audits selfReview', async () => {
    const h = harness(ADMIN_ID);
    const result = await h.service.confirm(admin, 'attempt-public', {
      allowSelfReview: true,
    });
    expect(result.status).toBe('CONFIRMED');
    expect(h.state.invoiceStatus).toBe('PAID');
    expect(h.tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PAID' }),
      }),
    );
    expect(auditMetadata(h.audit)).toEqual(
      expect.objectContaining({ selfReview: true }),
    );
  });

  it('rejects an own payment with allowSelfReview and audits selfReview', async () => {
    const h = harness(ADMIN_ID);
    const result = await h.service.reject(
      admin,
      'attempt-public',
      PaymentRejectionReason.OTHER,
      'Тестовая оплата',
      { allowSelfReview: true },
    );
    expect(result.status).toBe('REJECTED');
    expect(auditMetadata(h.audit)).toEqual(
      expect.objectContaining({
        reason: PaymentRejectionReason.OTHER,
        selfReview: true,
      }),
    );
  });

  it('keeps reviewing a client payment unchanged, without a selfReview mark', async () => {
    const h = harness(CLIENT_ID);
    const result = await h.service.confirm(admin, 'attempt-public');
    expect(result.status).toBe('CONFIRMED');
    expect(auditMetadata(h.audit)).not.toHaveProperty('selfReview');

    const r = harness(CLIENT_ID);
    await r.service.reject(
      admin,
      'attempt-public',
      PaymentRejectionReason.AMOUNT_MISMATCH,
    );
    expect(auditMetadata(r.audit)).not.toHaveProperty('selfReview');
  });

  it('never lets a client review a payment, even with allowSelfReview', async () => {
    const client = user(CLIENT_ID, UserRole.CLIENT);
    const h = harness(CLIENT_ID);
    await expect(
      h.service.confirm(client, 'attempt-public', { allowSelfReview: true }),
    ).rejects.toThrow('Administrator access required');
    await expect(
      h.service.reject(
        client,
        'attempt-public',
        PaymentRejectionReason.AMOUNT_MISMATCH,
        undefined,
        { allowSelfReview: true },
      ),
    ).rejects.toThrow('Administrator access required');
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('PaymentReviewService custom handwriting setup', () => {
  const admin = user(ADMIN_ID, UserRole.ADMIN);
  const setupSnapshot = {
    breakdown: {
      lineItems: [
        { kind: 'TARIFF', ruleCode: 'tariff:tv' },
        { kind: 'HANDWRITING_SETUP', ruleCode: 'handwriting-setup:profile-a' },
      ],
    },
  };

  it('emits handwriting.setup-paid.v1 when the invoice carries the setup line', async () => {
    const h = harness(CLIENT_ID, setupSnapshot);
    await h.service.confirm(admin, 'attempt-public');
    expect(h.tx.outboxMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: 'handwriting.setup-paid.v1',
        aggregateId: 'invoice-1',
        idempotencyKey: 'handwriting.setup-paid:invoice-1',
        payload: expect.objectContaining({
          invoiceId: 'invoice-1',
          reviewedByUserId: ADMIN_ID,
        }),
      }),
    });
  });

  it('does not emit the setup event for an invoice without the setup line', async () => {
    const h = harness(CLIENT_ID);
    await h.service.confirm(admin, 'attempt-public');
    expect(h.tx.outboxMessage.create).toHaveBeenCalledTimes(1);
    expect(h.tx.outboxMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: 'payment.confirmed.v1' }),
    });
  });
});
