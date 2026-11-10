import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  InvoiceKind,
  InvoiceStatus,
  OrderFileStatus,
  OrderFileType,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentMethod,
  PricingAdjustmentStatus,
  UserRole,
} from '../src/generated/prisma/enums.js';
import { PaymentReviewService } from '../src/modules/payments/payment-review.service.js';

describe('payments (integration)', () => {
  let application: INestApplication;
  let prisma: PrismaService;
  let review: PaymentReviewService;
  const telegramBase = BigInt(2_000_000_000 + randomInt(1, 10_000_000));
  const createdUserIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdAttemptIds: string[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    application = module.createNestApplication();
    await application.init();
    prisma = application.get(PrismaService);
    review = application.get(PaymentReviewService);
  });

  afterAll(async () => {
    await prisma.paymentJob.deleteMany({
      where: {
        OR: [
          { orderId: { in: createdOrderIds } },
          { paymentAttemptId: { in: createdAttemptIds } },
        ],
      },
    });
    await prisma.outboxMessage.deleteMany({
      where: {
        aggregateType: 'PaymentAttempt',
        aggregateId: { in: createdAttemptIds },
      },
    });
    await prisma.adminAuditEvent.deleteMany({
      where: { actorUserId: { in: createdUserIds } },
    });
    await prisma.orderEvent.deleteMany({
      where: { orderId: { in: createdOrderIds } },
    });
    await prisma.paymentAttempt.deleteMany({
      where: { invoice: { orderId: { in: createdOrderIds } } },
    });
    await prisma.orderFile.deleteMany({
      where: { orderId: { in: createdOrderIds } },
    });
    await prisma.invoice.deleteMany({
      where: { orderId: { in: createdOrderIds } },
    });
    await prisma.pricingAdjustment.deleteMany({
      where: { orderId: { in: createdOrderIds } },
    });
    await prisma.order.deleteMany({
      where: { id: { in: createdOrderIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await application.close();
  });

  it('confirms one attempt exactly once under concurrent review', async () => {
    const [client, admin] = await Promise.all([
      prisma.user.create({ data: { telegramId: telegramBase } }),
      prisma.user.create({
        data: { telegramId: telegramBase + 1n, role: UserRole.ADMIN },
      }),
    ]);
    createdUserIds.push(client.id, admin.id);
    const order = await prisma.order.create({
      data: {
        userId: client.id,
        status: OrderStatus.PAID,
        paymentHold: true,
      },
    });
    createdOrderIds.push(order.id);
    const adjustmentId = randomUUID();
    const adjustment = await prisma.pricingAdjustment.create({
      data: {
        id: adjustmentId,
        orderId: order.id,
        obligationKey: `SURCHARGE:${adjustmentId}`,
        status: PricingAdjustmentStatus.ACCEPTED,
        amountKgs: '100.00',
        breakdown: { test: true },
        reason: 'TEST_SURCHARGE',
        approvedByUserId: admin.id,
        acceptedAt: new Date(),
      },
    });
    const issuedAt = new Date();
    const invoice = await prisma.invoice.create({
      data: {
        orderId: order.id,
        pricingAdjustmentId: adjustment.id,
        kind: InvoiceKind.SURCHARGE,
        obligationKey: adjustment.obligationKey,
        status: InvoiceStatus.ISSUED,
        paymentMethod: PaymentMethod.BANK_CARD,
        amountKgs: '100.00',
        paymentDetailsSnapshot: { method: 'BANK_CARD', test: true },
        priceSnapshot: { test: true },
        issuedAt,
        expiresAt: new Date(issuedAt.getTime() + 600_000),
      },
    });
    const attempts: { id: string; publicId: string }[] = [];
    for (let index = 0; index < 2; index += 1) {
      const file = await prisma.orderFile.create({
        data: {
          orderId: order.id,
          type: OrderFileType.PAYMENT_RECEIPT,
          originalName: 'receipt.pdf',
          declaredMimeType: 'application/pdf',
          detectedMimeType: 'application/pdf',
          sizeBytes: 100n,
          sha256: `${index}`.padStart(64, '0'),
          storageKey: `test/${randomUUID()}.pdf`,
          status: OrderFileStatus.READY,
          isCurrent: false,
        },
      });
      const attempt = await prisma.paymentAttempt.create({
        data: {
          invoiceId: invoice.id,
          method: PaymentMethod.BANK_CARD,
          status: PaymentAttemptStatus.UNDER_REVIEW,
          receiptFileId: file.id,
        },
      });
      attempts.push(attempt);
      createdAttemptIds.push(attempt.id);
    }

    const results = await Promise.allSettled([
      review.confirm(admin, attempts[0]!.publicId),
      review.confirm(admin, attempts[1]!.publicId),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const persistedAttempts = await prisma.paymentAttempt.findMany({
      where: { invoiceId: invoice.id },
    });
    expect(
      persistedAttempts.filter(
        (attempt) => attempt.status === PaymentAttemptStatus.CONFIRMED,
      ),
    ).toHaveLength(1);
    await expect(
      prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } }),
    ).resolves.toMatchObject({ status: InvoiceStatus.PAID });
    await expect(
      prisma.order.findUniqueOrThrow({ where: { id: order.id } }),
    ).resolves.toMatchObject({ paymentHold: false });
    await expect(
      prisma.outboxMessage.count({
        where: {
          eventType: 'payment.confirmed.v1',
          aggregateId: { in: attempts.map((attempt) => attempt.id) },
        },
      }),
    ).resolves.toBe(1);
  });
});
