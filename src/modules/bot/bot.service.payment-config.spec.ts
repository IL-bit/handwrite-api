import { BadRequestException, ConflictException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import {
  BOT_CALLBACKS,
  BOT_MESSAGES,
  PAYMENT_TERMS_VERSION,
} from './bot.constants.js';
import { BotService, type BotResponse } from './bot.service.js';
import {
  TRANSACTION_ALREADY_SUBMITTED,
  TRANSACTION_HASH_INVALID,
} from '../payments/payments.service.js';
import {
  INVOICE_ISSUE_CONFLICT,
  InvoiceIssueConflictException,
} from '../invoices/invoice-issue.errors.js';

function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

const ADMIN_TG = 900_000_001;
const CLIENT_TG = 777_000_222;
const ORDER_ID = 'order-1';
const WALLET = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
let sequence = 5_000;

function callback(from: number, data: string, chatType = 'private') {
  sequence += 1;
  return {
    update_id: sequence,
    callback_query: {
      id: `cb-${sequence}`,
      from: { id: from, is_bot: false, first_name: 'U' },
      chat_instance: 'x',
      data,
      message: { message_id: 10, chat: { id: from, type: chatType } },
    },
  };
}

function text(from: number, value: string) {
  sequence += 1;
  return {
    update_id: sequence,
    message: {
      message_id: sequence,
      from: { id: from, is_bot: false, first_name: 'U' },
      chat: { id: from, type: 'private' },
      date: 1,
      text: value,
    },
  };
}

function photo(from: number) {
  sequence += 1;
  return {
    update_id: sequence,
    message: {
      message_id: sequence,
      from: { id: from, is_bot: false, first_name: 'U' },
      chat: { id: from, type: 'private' },
      date: 1,
      photo: [
        { file_id: 'small', file_size: 10 },
        { file_id: 'large', file_size: 2048 },
      ],
    },
  };
}

interface ConfigRow {
  id: string;
  method: string;
  version: number;
  enabled: boolean;
  cardNumber: string | null;
  cardRecipient: string | null;
  cardBankName: string | null;
  walletAddress: string | null;
  network: string | null;
  clientNote: string | null;
  createdAt: Date;
}

function harness(
  options: {
    admin?: boolean;
    termsAccepted?: boolean;
    available?: string[];
    session?: Record<string, unknown> | null;
    invoice?: Record<string, unknown> | null;
    configs?: ConfigRow[];
    /** Whether the order holds an unexpired capacity reservation. */
    reservationHeld?: boolean;
    /** Result of capacity.reserve(): `true` = a new hold was created. */
    reserveSucceeds?: boolean;
  } = {},
) {
  const isAdmin = options.admin ?? false;
  const state = {
    session: (options.session === undefined
      ? null
      : options.session === null
        ? null
        : {
            userId: 'user-id',
            orderId: null,
            returnState: null,
            flowData: null,
            screenMessageId: null,
            expiresAt: new Date(Date.now() + 3_600_000),
            version: 1,
            screenRevision: 0,
            ...options.session,
          }) as Record<string, unknown> | null,
    available: options.available ?? ['BANK_CARD'],
    configs: options.configs ?? ([] as ConfigRow[]),
    termsVersion:
      options.termsAccepted === false ? null : PAYMENT_TERMS_VERSION,
    invoice: options.invoice ?? null,
    reservationHeld: options.reservationHeld ?? true,
    reserveSucceeds: options.reserveSucceeds ?? true,
  };
  const user = () => ({
    id: 'user-id',
    telegramId: BigInt(isAdmin ? ADMIN_TG : CLIENT_TG),
    role: isAdmin ? UserRole.ADMIN : UserRole.CLIENT,
    isBlocked: false,
    username: 'client',
    firstName: 'U',
    lastName: null,
    paymentTermsVersion: state.termsVersion,
    paymentTermsAcceptedAt: null,
  });
  const writeSession = (args: {
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  }) => {
    const data = state.session === null ? args.create : args.update;
    state.session = {
      ...(state.session ?? {
        userId: 'user-id',
        orderId: null,
        returnState: null,
        screenMessageId: null,
        version: 1,
        screenRevision: 0,
      }),
      ...Object.fromEntries(
        Object.entries(data).filter(
          ([, value]) =>
            !(
              typeof value === 'object' &&
              value !== null &&
              'increment' in value
            ),
        ),
      ),
    };
    if (state.session.flowData === Prisma.JsonNull)
      state.session.flowData = null;
    return { ...state.session };
  };
  const prisma = {
    processedTelegramUpdate: {
      create: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    user: {
      findUnique: asyncFn(() => ({ id: 'user-id' })),
      update: asyncFn((args: { data: { paymentTermsVersion: number } }) => {
        state.termsVersion = args.data.paymentTermsVersion;
        return user();
      }),
    },
    botSession: {
      findFirst: asyncFn(() =>
        state.session === null ? null : { ...state.session },
      ),
      upsert: asyncFn(writeSession),
      updateMany: asyncFn((args: { data: Record<string, unknown> }) => {
        if (state.session === null) return { count: 0 };
        writeSession({ create: {}, update: args.data });
        return { count: 1 };
      }),
      deleteMany: asyncFn(() => {
        state.session = null;
        return { count: 1 };
      }),
    },
    invoice: {
      findFirst: asyncFn((args: { where: { status?: unknown } }) => {
        if (state.invoice === null) return null;
        const status = args.where.status;
        if (typeof status === 'string' && status !== state.invoice.status) {
          return null;
        }
        return { ...state.invoice };
      }),
    },
    order: {
      findFirst: asyncFn(() => ({ publicId: 'HW-ORDER-1' })),
    },
    capacityReservation: {
      findFirst: asyncFn(() =>
        state.reservationHeld ? { id: 'reservation-1' } : null,
      ),
    },
    paymentAttempt: {
      count: asyncFn(() => 0),
    },
  };
  const active = (method: string) =>
    [...state.configs].reverse().find((row) => row.method === method) ?? null;
  const paymentConfigs = {
    getActive: asyncFn((method: string) => active(method)),
    getAvailableMethods: asyncFn(() => [...state.available]),
    isBankFlowTechnicallyAllowed: () => true,
    missingReceiptUploadVariables: () => [],
    countIssuedInvoices: asyncFn(() => 2),
    history: asyncFn(() => []),
    previousVersion: asyncFn(() => null),
    update: asyncFn(
      (
        _admin: unknown,
        method: string,
        patch: Record<string, unknown>,
        expectedVersion: number,
      ) => {
        const current = active(method);
        if ((current?.version ?? 0) !== expectedVersion) {
          throw new ConflictException('PAYMENT_CONFIG_CHANGED');
        }
        const row: ConfigRow = {
          id: `cfg-${state.configs.length + 1}`,
          method,
          version: expectedVersion + 1,
          enabled: false,
          cardNumber: null,
          cardRecipient: null,
          cardBankName: null,
          walletAddress: null,
          network: null,
          clientNote: null,
          createdAt: new Date(),
          ...(current ?? {}),
          ...patch,
        };
        row.id = `cfg-${state.configs.length + 1}`;
        row.version = expectedVersion + 1;
        state.configs.push(row);
        return {
          changed: true,
          config: row,
          changedFields: Object.keys(patch),
        };
      },
    ),
  };
  const exchangeRates = {
    getEffective: asyncFn(() => null),
    getLatest: asyncFn(() => null),
    history: asyncFn(() => []),
  };
  const invoices = {
    issueInvoice: asyncFn(
      (_user: unknown, _publicId: string, method: string) => {
        const card = active('BANK_CARD');
        state.invoice = {
          ...(state.invoice ?? {}),
          status: 'ISSUED',
          paymentMethod: method,
          paymentDetailsSnapshot: {
            method,
            cardNumber: card?.cardNumber ?? '4111111111111111',
            configId: card?.id ?? 'cfg-1',
            configVersion: card?.version ?? 1,
            instructionVersion: 2,
          },
        };
        return { ...state.invoice };
      },
    ),
    createReplacementDraft: asyncFn(() => ({})),
    ensurePayableDocument: asyncFn(() => true),
  };
  const payments = {
    assertTransactionHashAvailable: asyncFn((value: string) => {
      if (value === 'dup'.padEnd(64, 'a')) {
        throw new ConflictException(TRANSACTION_ALREADY_SUBMITTED);
      }
      if (!/^[a-f0-9]{64}$/u.test(value)) {
        throw new BadRequestException(TRANSACTION_HASH_INVALID);
      }
      return value;
    }),
    submitUsdtPayment: asyncFn(() => ({ id: 'attempt-1' })),
    submitBankReceipt: asyncFn(() => ({ id: 'attempt-2' })),
  };
  const telegramFiles = { download: asyncFn(() => 'stream') };
  const adminGuard = { canActivate: asyncFn(() => isAdmin) };
  const users = { upsertTelegramUser: asyncFn(user) };
  const logger = { warn: jest.fn(), info: jest.fn() };
  const orders = { findActiveDraft: asyncFn(() => null) };
  const capacity = {
    reserve: asyncFn(() => {
      if (state.reserveSucceeds) state.reservationHeld = true;
      return {
        estimate: { status: state.reserveSucceeds ? 'FEASIBLE' : 'INFEASIBLE' },
        reservation: state.reserveSucceeds ? { id: 'reservation-2' } : null,
      };
    }),
  };
  const positional: unknown[] = [
    prisma,
    users,
    adminGuard,
    logger,
    orders,
    undefined,
    telegramFiles,
  ];
  while (positional.length < 22) positional.push(undefined);
  positional[20] = capacity;
  positional.push(invoices, payments);
  while (positional.length < 30) positional.push(undefined);
  positional.push(paymentConfigs, exchangeRates);
  const service = new (
    BotService as unknown as new (...args: unknown[]) => BotService
  )(...positional);
  return {
    service,
    state,
    paymentConfigs,
    invoices,
    payments,
    prisma,
    capacity,
    logger,
    run: async (update: unknown) =>
      (await service.process(update)) as BotResponse,
  };
}

const invoiceDraft = {
  id: 'inv-1',
  publicId: '11111111-1111-1111-1111-111111111111',
  status: 'DRAFT',
  paymentMethod: null,
  amountKgs: new Prisma.Decimal('1500'),
  amountUsdt: null,
  exchangeRate: null,
  expiresAt: new Date(Date.now() + 600_000),
  paymentDetailsSnapshot: null,
};

function card(version: number, cardNumber: string, enabled = true): ConfigRow {
  return {
    id: `cfg-${version}`,
    method: 'BANK_CARD',
    version,
    enabled,
    cardNumber,
    cardRecipient: 'Иван И.',
    cardBankName: null,
    walletAddress: null,
    network: null,
    clientNote: null,
    createdAt: new Date('2026-11-15T12:40:00Z'),
  };
}

describe('admin payment method settings', () => {
  it('number → confirmation → saved; the message with the number is deleted', async () => {
    const h = harness({ admin: true, configs: [card(1, '4111111111111234')] });
    const start = await h.run(
      callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG_CARD_NUMBER),
    );
    expect(start.text).toContain('Отправьте номер карты сообщением');
    expect(h.state.session?.state).toBe('ADMIN_AWAITING_PAYMENT_CARD_NUMBER');

    const typed = await h.run(text(ADMIN_TG, '5555 5555-5555 4444'));
    expect(typed.deleteSourceMessage).toBe(true);
    expect(typed.text).toContain('Проверьте новый номер карты');
    expect(typed.text).toContain('Было: •••• •••• •••• 1234');
    expect(typed.text).toContain('Станет: 5555 5555 5555 4444');
    expect(typed.text).toContain('Уже выставленные счета (2 шт.)');
    expect(h.state.session?.state).toBe('ADMIN_PAYMENT_CONFIG_CONFIRMATION');
    expect(h.paymentConfigs.update).not.toHaveBeenCalled();

    const saved = await h.run(
      callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG_CONFIRM),
    );
    expect(h.paymentConfigs.update).toHaveBeenCalledWith(
      expect.anything(),
      'BANK_CARD',
      { cardNumber: '5555555555554444' },
      1,
    );
    expect(saved.text).toContain('Сохранено, версия 2');
    // Unconfirmed values are dropped from the session after confirm.
    expect(h.state.session?.flowData ?? null).toBeNull();
  });

  it('repeats the prompt with a reason for an invalid number and keeps the state', async () => {
    const h = harness({ admin: true });
    await h.run(callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG_CARD_NUMBER));
    const wrong = await h.run(text(ADMIN_TG, '4111 1111 1111 1112'));
    expect(wrong.text).toContain('Номер не прошёл проверку контрольной суммы');
    const short = await h.run(text(ADMIN_TG, '1234'));
    expect(short.text).toContain('Должно быть 12–19 цифр');
    expect(h.state.session?.state).toBe('ADMIN_AWAITING_PAYMENT_CARD_NUMBER');
    expect(h.paymentConfigs.update).not.toHaveBeenCalled();
  });

  it('rejects a tampered TRC20 address and reports an unchanged one', async () => {
    const h = harness({
      admin: true,
      configs: [
        {
          ...card(1, ''),
          method: 'USDT_TRC20',
          cardNumber: null,
          cardRecipient: null,
          walletAddress: WALLET,
          network: 'TRC20',
        },
      ],
    });
    await h.run(callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG_USDT_WALLET));
    const bad = await h.run(text(ADMIN_TG, `${WALLET.slice(0, -1)}u`));
    expect(bad.text).toContain('контрольной суммы TRON');
    const same = await h.run(text(ADMIN_TG, WALLET));
    expect(same.text).toContain('Адрес не изменился');
    expect(h.paymentConfigs.update).not.toHaveBeenCalled();
  });

  it('denies non-admins on screens and on input', async () => {
    const h = harness({
      admin: false,
      session: {
        state: 'ADMIN_AWAITING_PAYMENT_CARD_NUMBER',
        flowData: {
          kind: 'input',
          field: 'cardNumber',
          method: 'BANK_CARD',
          expectedVersion: 0,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      },
    });
    const screen = await h.run(callback(CLIENT_TG, BOT_CALLBACKS.ADMIN_PAYCFG));
    expect(screen.callbackAnswer).toBe(BOT_MESSAGES.ADMIN_DENIED);
    expect(screen.text).toBeUndefined();
    const typed = await h.run(text(CLIENT_TG, '4111111111111111'));
    expect(typed.text).toBe(BOT_MESSAGES.ADMIN_DENIED);
    expect(h.paymentConfigs.update).not.toHaveBeenCalled();
    expect(h.paymentConfigs.getActive).not.toHaveBeenCalled();
  });

  it('works only in a private chat', async () => {
    const h = harness({ admin: true });
    const response = await h.run(
      callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG, 'group'),
    );
    expect(response.callbackAnswer).toBe(BOT_MESSAGES.PRIVATE_CHAT_ONLY);
  });

  it('does not treat a message after 10 minutes as a new number', async () => {
    const h = harness({
      admin: true,
      session: {
        state: 'ADMIN_AWAITING_PAYMENT_CARD_NUMBER',
        flowData: {
          kind: 'input',
          field: 'cardNumber',
          method: 'BANK_CARD',
          expectedVersion: 0,
          expiresAt: new Date(Date.now() - 1).toISOString(),
        },
      },
    });
    const late = await h.run(text(ADMIN_TG, '4111111111111111'));
    expect(late.text).toBe(BOT_MESSAGES.ADMIN_INPUT_EXPIRED);
    expect(late.deleteSourceMessage).toBe(true);
    expect(h.state.session?.state).toBe('IDLE');
    expect(h.paymentConfigs.update).not.toHaveBeenCalled();
  });

  it('asks for confirmation before disabling the last available method', async () => {
    const h = harness({ admin: true, configs: [card(3, '4111111111111111')] });
    const asked = await h.run(
      callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG_CARD_TOGGLE),
    );
    expect(asked.text).toContain(
      'Уже выставленные счета (2) остаются действительными',
    );
    expect(asked.text).toContain(
      'После этого клиенты не смогут оплатить ни один заказ',
    );
    expect(h.paymentConfigs.update).not.toHaveBeenCalled();
    await h.run(callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG_CONFIRM));
    expect(h.paymentConfigs.update).toHaveBeenCalledWith(
      expect.anything(),
      'BANK_CARD',
      { enabled: false },
      3,
    );
  });

  it('refuses to enable a method without mandatory details', async () => {
    const h = harness({ admin: true });
    const response = await h.run(
      callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG_CARD_TOGGLE),
    );
    expect(response.text).toContain('Сначала укажите номер карты');
    expect(h.paymentConfigs.update).not.toHaveBeenCalled();
  });

  it('shows on the overview what clients see', async () => {
    const h = harness({ admin: true, available: [] });
    const overview = await h.run(
      callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG),
    );
    expect(overview.text).toContain(
      '⚠️ Клиенты не могут оплатить заказ — ни один способ не доступен',
    );
  });
});

describe('client payment screen', () => {
  const awaitingMethod = {
    state: 'AWAITING_PAYMENT_METHOD',
    orderId: ORDER_ID,
  };

  it('shows only available methods and follows admin changes without a restart', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...invoiceDraft },
    });
    const unavailable = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_USDT),
    );
    expect(unavailable.text).toContain('💳 Оплата заказа');
    expect(unavailable.text).toContain(BOT_MESSAGES.PAYMENT_METHOD_UNAVAILABLE);
    expect(unavailable.text).not.toContain('настроен владельцем сервиса');
    const buttons = JSON.stringify(unavailable.keyboard);
    expect(buttons).toContain(BOT_CALLBACKS.ORDER_PAYMENT_BANK);
    expect(buttons).not.toContain(BOT_CALLBACKS.ORDER_PAYMENT_USDT);
    expect(h.invoices.issueInvoice).not.toHaveBeenCalled();

    h.state.available = ['BANK_CARD', 'USDT_TRC20'];
    const refreshed = await h.run(callback(CLIENT_TG, `order:pay:${ORDER_ID}`));
    expect(JSON.stringify(refreshed.keyboard)).toContain(
      BOT_CALLBACKS.ORDER_PAYMENT_USDT,
    );
  });

  it('redraws the screen when the method was disabled after it was shown', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...invoiceDraft },
      available: [],
    });
    const response = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_BANK),
    );
    expect(response.text).toContain('Этот способ оплаты сейчас недоступен');
    expect(response.callbackAnswer).toBe(
      BOT_MESSAGES.PAYMENT_METHOD_UNAVAILABLE,
    );
    expect(response.text).toContain(BOT_MESSAGES.PAYMENT_NO_METHODS);
  });

  it('requires consent before «✅ Я оплатил» and shows the exact-amount rules', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...invoiceDraft },
      termsAccepted: false,
      configs: [card(1, '4111111111111111')],
    });
    const consent = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_BANK),
    );
    expect(consent.text).toContain('Правила оплаты и возвратов');
    expect(JSON.stringify(consent.keyboard)).toContain('Понятно, согласен');
    expect(JSON.stringify(consent.keyboard)).not.toContain('Я оплатил');
    expect(h.invoices.issueInvoice).not.toHaveBeenCalled();

    const details = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_TERMS_ACCEPT),
    );
    expect(h.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentTermsVersion: PAYMENT_TERMS_VERSION,
        }),
      }),
    );
    expect(details.text).toContain('⚠️ Переведите ровно 1 500 KGS.');
    expect(details.text).toContain(BOT_MESSAGES.PAYMENT_NO_REFUND);
    expect(JSON.stringify(details.keyboard)).toContain('✅ Я оплатил');
  });

  it('keeps the card of an invoice issued before the change', async () => {
    const h = harness({
      session: awaitingMethod,
      available: [],
      configs: [card(2, '5555555555554444', false)],
      invoice: {
        ...invoiceDraft,
        status: 'ISSUED',
        paymentMethod: 'BANK_CARD',
        paymentDetailsSnapshot: {
          method: 'BANK_CARD',
          cardNumber: '4111111111111111',
          instructionVersion: 1,
        },
      },
    });
    h.invoices.issueInvoice.mockImplementationOnce(() =>
      Promise.resolve({ ...h.state.invoice! }),
    );
    const response = await h.run(callback(CLIENT_TG, `order:pay:${ORDER_ID}`));
    expect(response.text).toContain('4111 1111 1111 1111');
    expect(response.text).not.toContain('5555');
  });
});

describe('USDT payment evidence', () => {
  const issuedUsdt = {
    ...invoiceDraft,
    status: 'ISSUED',
    paymentMethod: 'USDT_TRC20',
    amountUsdt: new Prisma.Decimal('16.759777'),
    exchangeRate: new Prisma.Decimal('89.5'),
    paymentDetailsSnapshot: {
      method: 'USDT_TRC20',
      network: 'TRC20',
      walletAddress: WALLET,
      instructionVersion: 2,
    },
  };

  function evidenceHarness(step: string, extra: Record<string, unknown> = {}) {
    return harness({
      session: {
        state: 'AWAITING_PAYMENT_EVIDENCE',
        orderId: ORDER_ID,
        flowData: { paymentStep: step, ...extra },
      },
      invoice: { ...issuedUsdt },
    });
  }

  it('asks again for an invalid TXID and refuses a duplicate', async () => {
    const h = evidenceHarness('txid');
    const invalid = await h.run(text(CLIENT_TG, 'not-a-hash'));
    expect(invalid.text).toBe(BOT_MESSAGES.PAYMENT_TXID_INVALID);
    const duplicate = await h.run(text(CLIENT_TG, 'dup'.padEnd(64, 'a')));
    expect(duplicate.text).toBe(BOT_MESSAGES.PAYMENT_TRANSACTION_DUPLICATE);
    expect(h.state.session?.flowData).toEqual({ paymentStep: 'txid' });
  });

  it('needs the screenshot after the TXID before creating an attempt', async () => {
    const h = evidenceHarness('txid');
    const early = await h.run(photo(CLIENT_TG));
    expect(early.text).toContain('Сначала отправь хеш транзакции');
    expect(h.payments.submitUsdtPayment).not.toHaveBeenCalled();

    const hash = 'b'.repeat(64);
    const step2 = await h.run(text(CLIENT_TG, hash));
    expect(step2.text).toContain('Шаг 2 из 2');
    expect(h.payments.submitUsdtPayment).not.toHaveBeenCalled();

    const done = await h.run(photo(CLIENT_TG));
    expect(h.payments.submitUsdtPayment).toHaveBeenCalledWith(
      expect.anything(),
      issuedUsdt.publicId,
      hash,
      expect.objectContaining({
        declaredMimeType: 'image/jpeg',
        declaredSize: 2048,
      }),
    );
    expect(done.text).toContain('Оплата отправлена на проверку');
  });
});

describe('client payment issuance recovery', () => {
  const awaitingMethod = {
    state: 'AWAITING_PAYMENT_METHOD',
    orderId: ORDER_ID,
  };
  const initialDraft = {
    ...invoiceDraft,
    orderId: ORDER_ID,
    kind: 'INITIAL',
    amountKgs: new Prisma.Decimal('16.50'),
  };
  const usdtIssued = {
    ...initialDraft,
    status: 'ISSUED',
    paymentMethod: 'USDT_TRC20',
    amountUsdt: new Prisma.Decimal('0.185811'),
    exchangeRate: new Prisma.Decimal('88.8'),
    paymentDetailsSnapshot: {
      method: 'USDT_TRC20',
      network: 'TRC20',
      walletAddress: WALLET,
      instructionVersion: 2,
    },
  };
  const expired = () =>
    new InvoiceIssueConflictException(
      INVOICE_ISSUE_CONFLICT.RESERVATION_EXPIRED,
    );

  it('re-reserves an expired hold and issues USDT in the same click', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...initialDraft },
      available: ['BANK_CARD', 'USDT_TRC20'],
      reservationHeld: false,
    });
    h.invoices.issueInvoice
      .mockImplementationOnce(() => Promise.reject(expired()))
      .mockImplementationOnce(() => Promise.resolve({ ...usdtIssued }));
    const response = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_USDT),
    );
    expect(h.capacity.reserve).toHaveBeenCalledWith(
      expect.anything(),
      ORDER_ID,
    );
    expect(h.invoices.issueInvoice).toHaveBeenCalledTimes(2);
    expect(response.text).toContain('₮ Оплата USDT');
    expect(response.text).toContain('0.185811 USDT');
    expect(response.text).toContain('1 USDT = 88.80 KGS');
    expect(response.text).toContain(WALLET);
    expect(JSON.stringify(response.keyboard)).toContain('Скопировать кошелёк');
    expect(response.text).not.toContain('Состояние изменилось');
    expect(h.state.session?.state).toBe('AWAITING_PAYMENT_EVIDENCE');
  });

  it('shows «Бронь срока истекла» when the hold cannot be renewed', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...initialDraft },
      available: ['BANK_CARD', 'USDT_TRC20'],
      reservationHeld: false,
      reserveSucceeds: false,
    });
    h.invoices.issueInvoice.mockImplementation(() => Promise.reject(expired()));
    const response = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_USDT),
    );
    expect(response.text).toContain('⏳ Бронь срока истекла');
    expect(response.text).toContain('Пересчитаем срок и сумму');
    expect(response.text).not.toContain('Состояние изменилось');
    const buttons = JSON.stringify(response.keyboard);
    expect(buttons).toContain('🔄 Пересчитать срок');
    expect(buttons).toContain(`order:v:${ORDER_ID}`);
    expect(h.invoices.issueInvoice).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: 'PAYMENT_ISSUE_INVOICE_RESERVATION_EXPIRED',
        errorMessage: 'Capacity reservation is stale or expired',
      }),
      'Invoice issuance conflict',
    );
  });

  it('does not offer payment buttons once the hold has expired', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...initialDraft },
      available: ['BANK_CARD', 'USDT_TRC20'],
      reservationHeld: false,
      reserveSucceeds: false,
    });
    const blocked = await h.run(callback(CLIENT_TG, `order:pay:${ORDER_ID}`));
    expect(blocked.text).toContain('⏳ Бронь срока истекла');
    expect(JSON.stringify(blocked.keyboard)).not.toContain(
      BOT_CALLBACKS.ORDER_PAYMENT_USDT,
    );

    h.state.reserveSucceeds = true;
    const renewed = await h.run(callback(CLIENT_TG, `order:pay:${ORDER_ID}`));
    expect(renewed.text).toContain('💳 Оплата заказа');
    expect(JSON.stringify(renewed.keyboard)).toContain(
      BOT_CALLBACKS.ORDER_PAYMENT_USDT,
    );
  });

  it('shows the invoice already issued by card instead of a generic error', async () => {
    const h = harness({
      session: awaitingMethod,
      available: ['BANK_CARD', 'USDT_TRC20'],
      invoice: {
        ...initialDraft,
        status: 'ISSUED',
        paymentMethod: 'BANK_CARD',
        paymentDetailsSnapshot: {
          method: 'BANK_CARD',
          cardNumber: '4111111111111111',
          recipient: 'Илья.В',
          bankName: 'MBANK',
          instructionVersion: 2,
        },
      },
    });
    h.invoices.issueInvoice.mockImplementation(() =>
      Promise.reject(
        new InvoiceIssueConflictException(INVOICE_ISSUE_CONFLICT.NOT_DRAFT),
      ),
    );
    const response = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_USDT),
    );
    expect(response.text).toContain('💳 Оплата по карте');
    expect(response.text).toContain('уже выставлен счёт: Банковская карта');
    expect(response.text).toContain('4111 1111 1111 1111');
    expect(response.text).not.toContain('Состояние изменилось');
    const buttons = JSON.stringify(response.keyboard);
    expect(buttons).toContain('🔁 Сменить способ оплаты');
    expect(buttons).toContain(`event:reinvoice:${ORDER_ID}`);
  });

  it('retries a lost version race once', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...initialDraft },
      available: ['USDT_TRC20'],
    });
    h.invoices.issueInvoice
      .mockImplementationOnce(() =>
        Promise.reject(
          new InvoiceIssueConflictException(
            INVOICE_ISSUE_CONFLICT.VERSION_CONFLICT,
          ),
        ),
      )
      .mockImplementationOnce(() => Promise.resolve({ ...usdtIssued }));
    const response = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_USDT),
    );
    expect(h.invoices.issueInvoice).toHaveBeenCalledTimes(2);
    expect(response.text).toContain('₮ Оплата USDT');
  });

  it('answers an unknown conflict with «Не удалось выдать реквизиты»', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...initialDraft },
      available: ['USDT_TRC20'],
    });
    h.invoices.issueInvoice.mockImplementation(() =>
      Promise.reject(new ConflictException('Something else')),
    );
    const response = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_USDT),
    );
    expect(response.text).toContain('Не удалось выдать реквизиты');
    expect(response.text).not.toContain('Состояние изменилось');
    const buttons = JSON.stringify(response.keyboard);
    expect(buttons).toContain('📦 Открыть заказ');
    expect(buttons).toContain(BOT_CALLBACKS.SUPPORT);
  });

  it('keeps PAYMENT_METHOD_UNAVAILABLE when the rate vanished between screen and click', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...initialDraft },
      available: ['BANK_CARD', 'USDT_TRC20'],
    });
    const { ServiceUnavailableException } = await import('@nestjs/common');
    h.invoices.issueInvoice.mockImplementation(() =>
      Promise.reject(
        new ServiceUnavailableException('USDT exchange rate is unavailable'),
      ),
    );
    const response = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_USDT),
    );
    expect(response.callbackAnswer).toBe(
      BOT_MESSAGES.PAYMENT_METHOD_UNAVAILABLE,
    );
    expect(response.text).not.toContain('Функция пока недоступна');
  });

  it('shows the card number, recipient, bank and a copy button for «💳 Банковская карта»', async () => {
    const h = harness({
      session: awaitingMethod,
      invoice: { ...initialDraft },
      available: ['BANK_CARD', 'USDT_TRC20'],
    });
    h.invoices.issueInvoice.mockImplementationOnce(() =>
      Promise.resolve({
        ...initialDraft,
        status: 'ISSUED',
        paymentMethod: 'BANK_CARD',
        paymentDetailsSnapshot: {
          method: 'BANK_CARD',
          cardNumber: '4111111111111111',
          recipient: 'Илья.В',
          bankName: 'MBANK',
          instructionVersion: 2,
        },
      }),
    );
    const response = await h.run(
      callback(CLIENT_TG, BOT_CALLBACKS.ORDER_PAYMENT_BANK),
    );
    expect(response.text).toContain('💳 Оплата по карте');
    expect(response.text).toContain('4111 1111 1111 1111');
    expect(response.text).toContain('Получатель: Илья.В');
    expect(response.text).toContain('Банк: MBANK');
    expect(JSON.stringify(response.keyboard)).toContain(
      '📋 Скопировать номер карты',
    );
  });
});

describe('generic error handler', () => {
  it('logs the conflict message for a support reference', async () => {
    const h = harness({ admin: true });
    h.paymentConfigs.getActive.mockImplementation(() =>
      Promise.reject(new ConflictException('Some conflict')),
    );
    await h.run(callback(ADMIN_TG, BOT_CALLBACKS.ADMIN_PAYCFG));
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: 'BOT_STATE_CONFLICT',
        errorMessage: 'Some conflict',
      }),
      'Telegram action rejected',
    );
  });
});
