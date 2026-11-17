import { jest } from '@jest/globals';
import { BOT_MESSAGES } from './bot.constants.js';
import {
  paymentConfirmedText,
  TelegramTransport,
} from './telegram.transport.js';

function transportWith(prisma: Record<string, unknown>) {
  const values: Record<string, unknown> = {
    TELEGRAM_ENABLED: true,
    TELEGRAM_TRANSPORT: 'webhook',
    TELEGRAM_BOT_TOKEN: 'placeholder',
    TELEGRAM_ADMIN_ID: '900000001',
  };
  const transport = new TelegramTransport(
    { get: (key: string) => values[key] } as never,
    {} as never,
    { info: jest.fn(), warn: jest.fn() } as never,
    prisma as never,
  );
  const telegram = (
    transport as unknown as {
      bot: {
        telegram: { sendMessage: (...args: unknown[]) => Promise<unknown> };
      };
    }
  ).bot.telegram;
  const sendMessage = jest.spyOn(telegram, 'sendMessage').mockResolvedValue({});
  return { transport, sendMessage };
}

describe('payment notifications', () => {
  it('sends the payment rules and «💳 Новый счёт» on AMOUNT_MISMATCH', async () => {
    const job = {
      id: 'job-1',
      type: 'SEND_PAYMENT_RESULT_NOTIFICATION',
      attempts: 0,
      paymentAttempt: {
        status: 'REJECTED',
        rejectionReasonCode: 'AMOUNT_MISMATCH',
        rejectionMessage: null,
        invoice: {
          orderId: 'order-1',
          order: { user: { telegramId: 42n }, publicId: 'HW-1' },
        },
      },
    };
    const update = jest.fn(() => Promise.resolve({}));
    const { transport, sendMessage } = transportWith({
      paymentJob: {
        findFirst: jest.fn(() => Promise.resolve(job)),
        updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
        update,
      },
    });
    await (
      transport as unknown as {
        deliverPendingPaymentNotification(): Promise<void>;
      }
    ).deliverPendingPaymentNotification();
    const [chatId, text, options] = sendMessage.mock.calls[0] as [
      string,
      string,
      unknown,
    ];
    expect(chatId).toBe('42');
    expect(text).toContain(BOT_MESSAGES.PAYMENT_AMOUNT_MISMATCH);
    expect(JSON.stringify(options)).toContain('event:reinvoice:order-1');
    expect(JSON.stringify(options)).toContain('💳 Новый счёт');
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED' }),
      }),
    );
  });

  it('renders the daily USDT reminder with «Оставить» only when a rate exists', async () => {
    const notification = {
      id: 'n-1',
      type: 'USDT_RATE_REMINDER',
      attempts: 0,
      user: { telegramId: 900000001n },
      payload: {
        date: '2026-11-16',
        rate: '89.50000000',
        rateCreatedAt: '2026-11-15T06:04:00.000Z',
        validUntil: '2026-11-16T08:00:00.000Z',
      },
    };
    const { transport, sendMessage } = transportWith({
      botNotification: {
        findFirst: jest.fn(() => Promise.resolve(notification)),
        updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
        update: jest.fn(() => Promise.resolve({})),
      },
    });
    await (
      transport as unknown as { deliverBotNotification(): Promise<void> }
    ).deliverBotNotification();
    const [, text, options] = sendMessage.mock.calls[0] as [
      string,
      string,
      unknown,
    ];
    expect(text).toContain(
      'Текущий курс: 1 USDT = 89.50 KGS (введён вчера в 12:04)',
    );
    expect(text).toContain('Действует до: сегодня 14:00');
    expect(JSON.stringify(options)).toContain('✅ Оставить 89.50');
    expect(JSON.stringify(options)).toContain('admin:paycfg:rate:keep');
  });
});

describe('payment confirmed text', () => {
  const order = {
    status: 'PAID',
    paymentHold: false,
    productionHoldReason: null,
  };

  it('does not promise production while the order is partly unpaid', () => {
    const text = paymentConfirmedText({
      ...order,
      status: 'AWAITING_PAYMENT',
      paymentHold: true,
    });

    expect(text).toContain('после полной оплаты');
    expect(text).not.toContain('готовится к производству');
  });

  it('keeps the handwriting wait message', () => {
    expect(
      paymentConfirmedText({
        ...order,
        status: 'WAITING_FOR_HANDWRITING',
        productionHoldReason: 'HANDWRITING_NOT_READY',
      }),
    ).toContain('ожидает проверки вашего шрифта');
  });

  it('confirms a fully paid order without claiming it is already queued', () => {
    expect(paymentConfirmedText(order)).toBe(
      '✅ Оплата подтверждена. Заказ принят и готовится к производству.',
    );
  });
});
