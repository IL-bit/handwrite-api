import { ForbiddenException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { BotService, type BotResponse } from './bot.service.js';
import { PAYMENT_SELF_REVIEW_FORBIDDEN } from '../payments/payment-review.service.js';
import type { PaymentSelfReviewPolicy } from '../../config/app.config.js';

const ADMIN_TG = 900_000_001;
const ADMIN_ID = 'admin-user';
const ATTEMPT_ID = 'attempt-1';
const ORDER_PUBLIC_ID = 'a1b2c3d4-0000-0000-0000-000000000000';
let sequence = 9_000;

function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

function callback(data: string) {
  sequence += 1;
  return {
    update_id: sequence,
    callback_query: {
      id: `cb-${sequence}`,
      from: { id: ADMIN_TG, is_bot: false, first_name: 'A' },
      chat_instance: 'x',
      data,
      message: { message_id: 10, chat: { id: ADMIN_TG, type: 'private' } },
    },
  };
}

function harness(policy: PaymentSelfReviewPolicy, ownOrder = true) {
  const orderUserId = ownOrder ? ADMIN_ID : 'client-user';
  const attempt = {
    id: ATTEMPT_ID,
    publicId: 'attempt-public',
    status: 'UNDER_REVIEW',
    method: 'BANK_CARD',
    transactionHash: null,
    submittedAt: new Date('2026-11-16T10:00:00Z'),
    receiptFile: null,
    invoice: {
      amountKgs: new Prisma.Decimal('1500'),
      amountUsdt: null,
      exchangeRate: null,
      exchangeRateSource: null,
      paymentDetailsSnapshot: {
        method: 'BANK_CARD',
        cardNumber: '4111111111111111',
        instructionVersion: 2,
      },
      order: {
        userId: orderUserId,
        publicId: ORDER_PUBLIC_ID,
        user: { firstName: 'A', lastName: null, username: null },
        tariffVersion: null,
      },
    },
  };
  const prisma = {
    processedTelegramUpdate: {
      create: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    botSession: {
      findFirst: asyncFn(() => null),
      upsert: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    paymentAttempt: { findUnique: asyncFn(() => attempt) },
  };
  const users = {
    upsertTelegramUser: asyncFn(() => ({
      id: ADMIN_ID,
      telegramId: BigInt(ADMIN_TG),
      role: UserRole.ADMIN,
      isBlocked: false,
    })),
  };
  const adminGuard = { canActivate: asyncFn(() => true) };
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
  const config = {
    get: (name: string) =>
      name === 'PAYMENT_SELF_REVIEW_POLICY' ? policy : undefined,
  };
  const forbidden = () => {
    throw new ForbiddenException(PAYMENT_SELF_REVIEW_FORBIDDEN);
  };
  const guarded = (options?: { allowSelfReview?: boolean }) => {
    if (ownOrder && options?.allowSelfReview !== true) forbidden();
    return { id: ATTEMPT_ID };
  };
  const paymentReview = {
    confirm: asyncFn(
      (_user: unknown, _id: string, options?: { allowSelfReview?: boolean }) =>
        guarded(options),
    ),
    reject: asyncFn(
      (
        _user: unknown,
        _id: string,
        _reason: string,
        _message?: string,
        options?: { allowSelfReview?: boolean },
      ) => guarded(options),
    ),
  };
  const positional: unknown[] = [prisma, users, adminGuard, logger];
  while (positional.length < 24) positional.push(undefined);
  positional[7] = config;
  positional.push(paymentReview);
  const service = new (
    BotService as unknown as new (...args: unknown[]) => BotService
  )(...positional);
  return {
    paymentReview,
    logger,
    run: async (data: string) =>
      (await service.process(callback(data))) as BotResponse,
  };
}

describe('admin review of a payment for their own order', () => {
  describe('PAYMENT_SELF_REVIEW_POLICY=ALLOW_WITH_CONFIRMATION', () => {
    it('asks for a second confirmation before confirming', async () => {
      const h = harness('ALLOW_WITH_CONFIRMATION');

      const first = await h.run(`admin:pay:confirm:${ATTEMPT_ID}`);
      expect(first.text).toContain('Это оплата вашего собственного заказа');
      expect(first.text).toContain(ORDER_PUBLIC_ID);
      expect(first.text).toContain('самопроверка');
      const keyboard = JSON.stringify(first.keyboard);
      expect(keyboard).toContain(`admin:pay:sconfirm:${ATTEMPT_ID}`);
      expect(keyboard).toContain(`admin:pay:view:${ATTEMPT_ID}`);
      expect(h.paymentReview.confirm).not.toHaveBeenCalled();

      const second = await h.run(`admin:pay:sconfirm:${ATTEMPT_ID}`);
      expect(second.text).toContain('Оплата подтверждена');
      expect(h.paymentReview.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ id: ADMIN_ID }),
        'attempt-public',
        { allowSelfReview: true },
      );
    });

    it('asks for a second confirmation before rejecting', async () => {
      const h = harness('ALLOW_WITH_CONFIRMATION');

      const first = await h.run(`admin:pay:reject:a:${ATTEMPT_ID}`);
      expect(first.text).toContain('Это оплата вашего собственного заказа');
      expect(JSON.stringify(first.keyboard)).toContain(
        `admin:pay:sreject:a:${ATTEMPT_ID}`,
      );
      expect(h.paymentReview.reject).not.toHaveBeenCalled();

      const second = await h.run(`admin:pay:sreject:a:${ATTEMPT_ID}`);
      expect(second.text).toContain('Оплата отклонена');
      expect(h.paymentReview.reject).toHaveBeenCalledWith(
        expect.objectContaining({ id: ADMIN_ID }),
        'attempt-public',
        'AMOUNT_MISMATCH',
        undefined,
        { allowSelfReview: true },
      );
    });

    it('keeps a client payment a single-step decision', async () => {
      const h = harness('ALLOW_WITH_CONFIRMATION', false);
      const response = await h.run(`admin:pay:confirm:${ATTEMPT_ID}`);
      expect(response.text).toContain('Оплата подтверждена');
      expect(h.paymentReview.confirm).toHaveBeenCalledWith(
        expect.anything(),
        'attempt-public',
        { allowSelfReview: false },
      );
    });
  });

  describe('PAYMENT_SELF_REVIEW_POLICY=FORBID', () => {
    it('hides decision buttons on the own payment card', async () => {
      const h = harness('FORBID');
      const response = await h.run(`admin:pay:view:${ATTEMPT_ID}`);
      const keyboard = JSON.stringify(response.keyboard);
      expect(keyboard).not.toContain('admin:pay:confirm:');
      expect(keyboard).not.toContain('admin:pay:reject:');
      expect(response.text).toContain(
        'её должен проверить другой администратор',
      );
    });

    it('explains a stale decision callback instead of a generic denial', async () => {
      const h = harness('FORBID');
      for (const data of [
        `admin:pay:confirm:${ATTEMPT_ID}`,
        `admin:pay:sconfirm:${ATTEMPT_ID}`,
        `admin:pay:reject:a:${ATTEMPT_ID}`,
        `admin:pay:sreject:a:${ATTEMPT_ID}`,
      ]) {
        const response = await h.run(data);
        expect(response.text).toContain('Нельзя проверить свою оплату');
        expect(response.text).toContain('PAYMENT_SELF_REVIEW_POLICY=FORBID');
        expect(response.text).not.toContain('Недостаточно прав');
      }
    });

    it('logs the forbidden reason for the support reference', async () => {
      const h = harness('FORBID');
      await h.run(`admin:pay:confirm:${ATTEMPT_ID}`);
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          errorCode: PAYMENT_SELF_REVIEW_FORBIDDEN,
          errorMessage: PAYMENT_SELF_REVIEW_FORBIDDEN,
        }),
        'Telegram action rejected',
      );
    });
  });

  it('logs the message of a generic ForbiddenException', async () => {
    const h = harness('ALLOW_WITH_CONFIRMATION', false);
    h.paymentReview.confirm.mockImplementationOnce(() =>
      Promise.reject(new ForbiddenException('Administrator access required')),
    );
    const response = await h.run(`admin:pay:confirm:${ATTEMPT_ID}`);
    expect(response.text).toContain('Недостаточно прав');
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: 'BOT_ACCESS_DENIED',
        errorMessage: 'Administrator access required',
      }),
      'Telegram action rejected',
    );
  });
});
