import { Prisma } from '../../generated/prisma/client.js';
import type {
  ManualExchangeRate,
  PaymentMethodConfig,
} from '../../generated/prisma/client.js';
import { PaymentMethod } from '../../generated/prisma/enums.js';
import { cardScreenText, overviewText } from './payment-settings.view.js';

const NOW = new Date('2026-11-15T17:32:00Z'); // 23:32 Asia/Bishkek

function config(
  overrides: Partial<PaymentMethodConfig> & Pick<PaymentMethodConfig, 'method'>,
): PaymentMethodConfig {
  return {
    id: `cfg-${overrides.method}`,
    version: 1,
    status: 'ACTIVE',
    enabled: true,
    cardNumber: null,
    cardRecipient: null,
    cardBankName: null,
    walletAddress: null,
    network: null,
    clientNote: null,
    createdByUserId: 'admin',
    createdAt: new Date('2026-11-15T17:00:00Z'),
    ...overrides,
  };
}

const card = config({
  method: PaymentMethod.BANK_CARD,
  version: 4,
  cardNumber: '4111111111116462',
  cardRecipient: 'Илья.В',
  cardBankName: 'MBANK',
});
const usdt = config({
  method: PaymentMethod.USDT_TRC20,
  version: 2,
  walletAddress: 'TFgoAAAAAAAAAAAAAAAAAAAAAAAAARe9j',
  network: 'TRC20',
});

function rate(overrides: Partial<ManualExchangeRate> = {}): ManualExchangeRate {
  return {
    id: 'rate-1',
    rate: new Prisma.Decimal('88.8'),
    note: null,
    createdAt: new Date('2026-11-15T17:32:00Z'),
    validUntil: new Date('2026-11-16T08:00:00Z'),
    revokedAt: null,
    ...overrides,
  } as ManualExchangeRate;
}

describe('payment settings overview', () => {
  it('says the enabled card is NOT visible and names the env variables', () => {
    const text = overviewText({
      card,
      usdt,
      rate: rate(),
      available: [PaymentMethod.USDT_TRC20],
      bankFlowAllowed: false,
      missingReceiptVariables: [
        'PAYMENT_RECEIPT_MAX_SIZE_BYTES',
        'PAYMENT_RECEIPT_RETENTION_DAYS',
      ],
      now: NOW,
    });
    expect(text).toContain(
      '💳 Банковская карта — ⚠️ включена, но клиенты её НЕ видят',
    );
    expect(text).toContain(
      'Задайте PAYMENT_RECEIPT_MAX_SIZE_BYTES и PAYMENT_RECEIPT_RETENTION_DAYS в env и перезапустите бота',
    );
    expect(text).not.toContain('Банковская карта — ✅ включена');
    expect(text).toContain('Видят клиенты: ❌ нет');
    expect(text).toContain('₮ USDT TRC20 — ✅ включён');
    expect(text).toContain('Видят клиенты: ✅ да');
    expect(text).toContain('Клиенты сейчас видят: ₮ USDT TRC20');
    // Never the full card number.
    expect(text).not.toContain('4111111111116462');
  });

  it('gives a concrete reason for each hidden method', () => {
    const text = overviewText({
      card: { ...card, enabled: false },
      usdt,
      rate: null,
      latestRate: rate({ validUntil: new Date('2026-11-15T08:00:00Z') }),
      available: [],
      bankFlowAllowed: true,
      now: NOW,
    });
    expect(text).toContain('Банковская карта — ⏸ выключена');
    expect(text).toContain('Видят клиенты: ❌ нет — карта выключена');
    expect(text).toContain(
      '₮ USDT TRC20 — ⚠️ включён, но клиенты его НЕ видят',
    );
    expect(text).toContain('нет действующего курса (истёк');
    expect(text).toContain(
      '⚠️ Клиенты не могут оплатить заказ — ни один способ не доступен',
    );

    const noRate = overviewText({
      card: null,
      usdt,
      rate: null,
      latestRate: null,
      available: [],
      bankFlowAllowed: true,
      now: NOW,
    });
    expect(noRate).toContain('курс USDT ещё не вводился');

    const noPolicy = overviewText({
      card: null,
      usdt,
      rate: rate(),
      available: [],
      bankFlowAllowed: true,
      usdtPolicyApproved: false,
      now: NOW,
    });
    expect(noPolicy).toContain('политика расчёта USDT не утверждена');
  });

  it('shows no warning when both methods are visible', () => {
    const text = overviewText({
      card,
      usdt,
      rate: rate(),
      available: [PaymentMethod.BANK_CARD, PaymentMethod.USDT_TRC20],
      bankFlowAllowed: true,
      now: NOW,
    });
    expect(text).toContain('💳 Банковская карта — ✅ включена');
    expect(text).not.toContain('НЕ видят');
    expect(text).toContain(
      'Клиенты сейчас видят: 💳 Банковская карта, ₮ USDT TRC20',
    );
  });
});

describe('card settings screen', () => {
  it('repeats the receipt reason when the card is enabled but hidden', () => {
    const text = cardScreenText(card, false, undefined, {
      bankFlowAllowed: false,
      missingReceiptVariables: ['PAYMENT_RECEIPT_RETENTION_DAYS'],
    });
    expect(text).toContain('⚠️ включена, но клиенты её НЕ видят');
    expect(text).toContain(
      'Задайте PAYMENT_RECEIPT_RETENTION_DAYS в env и перезапустите бота',
    );
  });

  it('keeps the plain wording for a visible card', () => {
    const text = cardScreenText(card, true);
    expect(text).toContain('Статус: ✅ включена');
    expect(text).toContain('Клиенты видят этот способ при оплате.');
  });
});
