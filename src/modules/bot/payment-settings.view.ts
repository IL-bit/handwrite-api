import { Prisma } from '../../generated/prisma/client.js';
import type {
  ManualExchangeRate,
  PaymentMethodConfig,
  User,
} from '../../generated/prisma/client.js';
import { PaymentMethod } from '../../generated/prisma/enums.js';
import {
  formatCardNumber,
  maskCardNumber,
  maskCardNumberLong,
  maskWalletAddress,
} from '../payments/payment-details.validation.js';
import type { PaymentConfigField } from '../payments/settings/payment-method-config.service.js';
import { BOT_MESSAGES } from './bot.constants.js';
import { escapeHtml, formatBishkekDate } from './telegram-ui.js';

export const METHOD_LABELS: Record<PaymentMethod, string> = {
  BANK_CARD: '💳 Банковская карта',
  USDT_TRC20: '₮ USDT TRC20',
};

export const METHOD_SHORT_LABELS: Record<PaymentMethod, string> = {
  BANK_CARD: 'Банковская карта',
  USDT_TRC20: 'USDT TRC20',
};

const FIELD_LABELS: Record<PaymentConfigField, string> = {
  enabled: 'вкл/выкл',
  cardNumber: 'номер карты',
  cardRecipient: 'получатель',
  cardBankName: 'банк',
  walletAddress: 'кошелёк',
  clientNote: 'подсказка клиенту',
};

/** `1 500 KGS` — amounts in the payment rules use the currency code. */
export function formatKgsCode(value: { toString(): string } | string): string {
  const amount = new Prisma.Decimal(value.toString()).toFixed(2);
  const [integer = '0', fraction = '00'] = amount.split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/gu, ' ');
  return `${grouped}${fraction === '00' ? '' : `.${fraction}`} KGS`;
}

export function formatUsdt(value: { toString(): string } | string): string {
  return `${new Prisma.Decimal(value.toString()).toFixed(6)} USDT`;
}

/** `89.50` — at least two decimals, up to the stored eight. */
export function formatRate(value: { toString(): string } | string): string {
  const fixed = new Prisma.Decimal(value.toString()).toFixed(8);
  const [integer, fraction = ''] = fixed.split('.');
  const trimmed = fraction.replace(/0+$/u, '').padEnd(2, '0');
  return `${integer}.${trimmed}`;
}

export function actorName(
  user: Pick<User, 'username' | 'firstName' | 'lastName'>,
): string {
  if (user.username !== null && user.username !== '') {
    return `@${escapeHtml(user.username)}`;
  }
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ');
  return name === '' ? 'администратор' : escapeHtml(name);
}

/** Exact-amount warning + no-refund lines for the payment details screen. */
export function exactAmountWarning(
  amountKgs: { toString(): string },
  amountUsdt?: { toString(): string } | null,
): string {
  const first =
    amountUsdt === undefined || amountUsdt === null
      ? BOT_MESSAGES.PAYMENT_EXACT_AMOUNT_KGS.replace(
          '{amount}',
          formatKgsCode(amountKgs),
        )
      : BOT_MESSAGES.PAYMENT_EXACT_AMOUNT_USDT.replace(
          '{amountKgs}',
          formatKgsCode(amountKgs),
        ).replace('{amountUsdt}', formatUsdt(amountUsdt));
  return `${first}\n${BOT_MESSAGES.PAYMENT_NO_REFUND}`;
}

/** Client-facing block of payment details (also used as admin preview). */
export function clientDetailsBlock(details: {
  method: PaymentMethod;
  cardNumber?: string | null;
  recipient?: string | null;
  bankName?: string | null;
  walletAddress?: string | null;
  clientNote?: string | null;
}): string[] {
  const lines: string[] = [];
  if (details.method === PaymentMethod.BANK_CARD) {
    lines.push(
      `Карта: <code>${escapeHtml(formatCardNumber(details.cardNumber ?? ''))}</code>`,
    );
    if (details.recipient) {
      lines.push(`Получатель: ${escapeHtml(details.recipient)}`);
    }
    if (details.bankName) lines.push(`Банк: ${escapeHtml(details.bankName)}`);
  } else {
    lines.push('Сеть: <b>TRC20</b>');
    lines.push(
      `Кошелёк: <code>${escapeHtml(details.walletAddress ?? '')}</code>`,
    );
  }
  if (details.clientNote) lines.push(`ℹ️ ${escapeHtml(details.clientNote)}`);
  return lines;
}

export function walletWithHighlight(wallet: string): string {
  return [
    `<code>${escapeHtml(wallet)}</code>`,
    `Начало и конец: <b>${escapeHtml(wallet.slice(0, 4))}</b> … <b>${escapeHtml(wallet.slice(-4))}</b>`,
  ].join('\n');
}

function hoursLeft(until: Date, now: Date): string {
  const hours = Math.max(
    0,
    Math.floor((until.getTime() - now.getTime()) / 3_600_000),
  );
  if (hours >= 1) return `ещё ${hours} ч`;
  const minutes = Math.max(
    0,
    Math.ceil((until.getTime() - now.getTime()) / 60_000),
  );
  return `ещё ${minutes} мин`;
}

export function rateBlock(
  rate: ManualExchangeRate | null,
  now: Date,
): string[] {
  if (rate === null) {
    return ['⚠️ Курс не задан — клиенты не видят USDT'];
  }
  return [
    `Курс: 1 USDT = ${formatRate(rate.rate)} KGS`,
    `Действует до: ${formatBishkekDate(rate.validUntil)} (${hoursLeft(rate.validUntil, now)})`,
    `Введён: ${formatBishkekDate(rate.createdAt)}${rate.note === null ? '' : ` · «${escapeHtml(rate.note)}»`}`,
  ];
}

/** Default env variables a bank card needs before it can accept receipts. */
export const RECEIPT_UPLOAD_VARIABLES = [
  'PAYMENT_RECEIPT_MAX_SIZE_BYTES',
  'PAYMENT_RECEIPT_RETENTION_DAYS',
] as const;

/** `Задайте A и B в env и перезапустите бота` (names only, no values). */
export function receiptEnvHint(
  missing: readonly string[] = RECEIPT_UPLOAD_VARIABLES,
): string {
  const names: readonly string[] =
    missing.length === 0 ? RECEIPT_UPLOAD_VARIABLES : missing;
  const joined =
    names.length === 1
      ? names.join('')
      : `${names.slice(0, -1).join(', ')} и ${names.slice(-1).join('')}`;
  return `Задайте ${joined} в env и перезапустите бота`;
}

export interface CardVisibilityInput {
  bankFlowAllowed: boolean;
  missingReceiptVariables?: readonly string[];
}

/** Concrete reason why clients do not see the card, or `null` if they can. */
export function cardHiddenReason(
  card: PaymentMethodConfig | null,
  input: CardVisibilityInput,
): string | null {
  if (card === null) return 'способ не настроен';
  if (!card.enabled) return 'карта выключена';
  if (card.cardNumber === null || card.cardNumber === '') {
    return 'не задан номер карты';
  }
  if (!input.bankFlowAllowed) {
    return `не настроен приём PDF-чеков. ${receiptEnvHint(input.missingReceiptVariables)}`;
  }
  return null;
}

export interface UsdtVisibilityInput {
  rate: ManualExchangeRate | null;
  latestRate?: ManualExchangeRate | null;
  usdtPolicyApproved?: boolean;
  now: Date;
}

/** Concrete reason why clients do not see USDT, or `null` if they can. */
export function usdtHiddenReason(
  usdt: PaymentMethodConfig | null,
  input: UsdtVisibilityInput,
): string | null {
  if (usdt === null) return 'способ не настроен';
  if (!usdt.enabled) return 'USDT выключен';
  if (
    usdt.walletAddress === null ||
    usdt.walletAddress === '' ||
    usdt.network !== 'TRC20'
  ) {
    return 'не задан кошелёк TRC20';
  }
  if (input.usdtPolicyApproved === false) {
    return 'политика расчёта USDT не утверждена';
  }
  if (input.rate === null) {
    const latest = input.latestRate ?? null;
    if (latest === null) return 'курс USDT ещё не вводился';
    if (latest.revokedAt !== null) {
      return `нет действующего курса (отозван ${formatBishkekDate(latest.revokedAt)})`;
    }
    if (latest.validUntil.getTime() <= input.now.getTime()) {
      return `нет действующего курса (истёк ${formatBishkekDate(latest.validUntil)})`;
    }
    return 'нет действующего курса';
  }
  return null;
}

export interface OverviewInput {
  card: PaymentMethodConfig | null;
  usdt: PaymentMethodConfig | null;
  rate: ManualExchangeRate | null;
  available: PaymentMethod[];
  bankFlowAllowed: boolean;
  /** Missing `PAYMENT_RECEIPT_*` variables (names only). */
  missingReceiptVariables?: readonly string[];
  /** Latest rate regardless of validity: explains "expired at …". */
  latestRate?: ManualExchangeRate | null;
  usdtPolicyApproved?: boolean;
  now?: Date;
}

function methodStatus(
  config: PaymentMethodConfig | null,
  method: PaymentMethod,
  visible?: boolean,
): string {
  if (config === null) return '— не настроен';
  const female = method === PaymentMethod.BANK_CARD;
  if (config.enabled && visible === false) {
    return female
      ? '⚠️ включена, но клиенты её НЕ видят'
      : '⚠️ включён, но клиенты его НЕ видят';
  }
  return config.enabled
    ? `✅ ${female ? 'включена' : 'включён'}`
    : `⏸ ${female ? 'выключена' : 'выключен'}`;
}

function visibilityLine(visible: boolean, reason: string | null): string {
  return visible
    ? 'Видят клиенты: ✅ да'
    : `Видят клиенты: ❌ нет — ${reason ?? 'причина не определена'}`;
}

export function overviewText(input: OverviewInput): string {
  const lines = ['<b>⚙️ Способы оплаты</b>', ''];
  const { card, usdt } = input;
  const now = input.now ?? new Date();
  const cardVisible = input.available.includes(PaymentMethod.BANK_CARD);
  const usdtVisible = input.available.includes(PaymentMethod.USDT_TRC20);
  lines.push(
    `${METHOD_LABELS.BANK_CARD} — ${methodStatus(card, PaymentMethod.BANK_CARD, cardVisible)}`,
  );
  if (card !== null) {
    const parts = [maskCardNumberLong(card.cardNumber)];
    if (card.cardRecipient) parts.push(escapeHtml(card.cardRecipient));
    if (card.cardBankName) parts.push(`Банк: ${escapeHtml(card.cardBankName)}`);
    lines.push(`   ${parts.join(' · ')}`);
    lines.push(
      `   версия ${card.version} · изменено ${formatBishkekDate(card.createdAt)}`,
    );
  }
  lines.push(
    `   ${visibilityLine(cardVisible, cardHiddenReason(card, input))}`,
  );
  lines.push('');
  lines.push(
    `${METHOD_LABELS.USDT_TRC20} — ${methodStatus(usdt, PaymentMethod.USDT_TRC20, usdtVisible)}`,
  );
  if (usdt !== null) {
    lines.push(`   ${maskWalletAddress(usdt.walletAddress)}`);
    lines.push(
      `   версия ${usdt.version} · изменено ${formatBishkekDate(usdt.createdAt)}`,
    );
  }
  const usdtReason = usdtHiddenReason(usdt, {
    rate: input.rate,
    latestRate: input.latestRate,
    usdtPolicyApproved: input.usdtPolicyApproved,
    now,
  });
  lines.push(`   ${visibilityLine(usdtVisible, usdtReason)}`);
  lines.push('');
  lines.push(
    input.available.length === 0
      ? '⚠️ Клиенты не могут оплатить заказ — ни один способ не доступен'
      : `Клиенты сейчас видят: ${input.available.map((method) => METHOD_LABELS[method]).join(', ')}`,
  );
  return lines.join('\n');
}

function hiddenLine(reason: string | null): string {
  return reason === null
    ? 'Клиенты сейчас не видят этот способ.'
    : `Клиенты сейчас не видят этот способ: ${reason}.`;
}

export function cardScreenText(
  card: PaymentMethodConfig | null,
  available: boolean,
  notice?: string,
  visibility: CardVisibilityInput = { bankFlowAllowed: true },
): string {
  const lines = ['<b>💳 Банковская карта</b>', ''];
  if (notice !== undefined) lines.push(notice, '');
  lines.push(
    `Статус: ${methodStatus(card, PaymentMethod.BANK_CARD, available)}`,
  );
  lines.push(
    `Номер: ${card === null ? '—' : maskCardNumberLong(card.cardNumber)}`,
  );
  lines.push(
    `Получатель: ${card?.cardRecipient ? escapeHtml(card.cardRecipient) : '—'}`,
  );
  lines.push(
    `Банк: ${card?.cardBankName ? escapeHtml(card.cardBankName) : '—'}`,
  );
  lines.push(
    `Подсказка клиенту: ${card?.clientNote ? escapeHtml(card.clientNote) : '—'}`,
  );
  if (card !== null) {
    lines.push(
      `Версия ${card.version} · изменено ${formatBishkekDate(card.createdAt)}`,
    );
  }
  lines.push('');
  lines.push(
    available
      ? 'Клиенты видят этот способ при оплате.'
      : hiddenLine(cardHiddenReason(card, visibility)),
  );
  return lines.join('\n');
}

export function usdtScreenText(
  usdt: PaymentMethodConfig | null,
  rate: ManualExchangeRate | null,
  available: boolean,
  now: Date,
  notice?: string,
  visibility: Pick<
    UsdtVisibilityInput,
    'latestRate' | 'usdtPolicyApproved'
  > = {},
): string {
  const lines = ['<b>₮ USDT TRC20</b>', ''];
  if (notice !== undefined) lines.push(notice, '');
  lines.push(
    `Статус: ${methodStatus(usdt, PaymentMethod.USDT_TRC20, available)}`,
  );
  lines.push(
    `Кошелёк: ${usdt?.walletAddress ? `<code>${escapeHtml(usdt.walletAddress)}</code>` : '—'}`,
  );
  lines.push('Сеть: TRC20');
  lines.push(
    `Подсказка клиенту: ${usdt?.clientNote ? escapeHtml(usdt.clientNote) : '—'}`,
  );
  if (usdt !== null) {
    lines.push(
      `Версия ${usdt.version} · изменено ${formatBishkekDate(usdt.createdAt)}`,
    );
  }
  lines.push('', ...rateBlock(rate, now), '');
  lines.push(
    available
      ? 'Клиенты видят этот способ при оплате.'
      : hiddenLine(usdtHiddenReason(usdt, { ...visibility, rate, now })),
  );
  return lines.join('\n');
}

export interface HistoryEntry {
  config: PaymentMethodConfig & {
    createdBy: Pick<User, 'username' | 'firstName' | 'lastName'>;
  };
  previous: PaymentMethodConfig | null;
}

function maskedChange(
  field: PaymentConfigField,
  before: PaymentMethodConfig | null,
  after: PaymentMethodConfig,
): string {
  const label = FIELD_LABELS[field];
  if (field === 'cardNumber') {
    return `${label}: ${maskCardNumber(before?.cardNumber)} → ${maskCardNumber(after.cardNumber)}`;
  }
  if (field === 'walletAddress') {
    return `${label}: ${maskWalletAddress(before?.walletAddress)} → ${maskWalletAddress(after.walletAddress)}`;
  }
  if (field === 'enabled') {
    return `${before?.enabled === true ? 'вкл' : 'выкл'} → ${after.enabled ? 'вкл' : 'выкл'}`;
  }
  return `${label} изменён`;
}

export function changedFieldsOf(
  before: PaymentMethodConfig | null,
  after: PaymentMethodConfig,
): PaymentConfigField[] {
  const fields: PaymentConfigField[] = [
    'enabled',
    'cardNumber',
    'cardRecipient',
    'cardBankName',
    'walletAddress',
    'clientNote',
  ];
  if (before === null) {
    return fields.filter((field) =>
      field === 'enabled' ? true : after[field] !== null,
    );
  }
  return fields.filter((field) => before[field] !== after[field]);
}

export function historyText(entries: HistoryEntry[]): string {
  if (entries.length === 0) {
    return '<b>🕘 История изменений</b>\n\nИзменений пока не было.';
  }
  const lines = ['<b>🕘 История изменений</b>', '', 'Последние 10 версий:'];
  for (const { config, previous } of entries) {
    const changes = changedFieldsOf(previous, config).map((field) =>
      maskedChange(field, previous, config),
    );
    lines.push(
      '',
      `${formatBishkekDate(config.createdAt)} · ${METHOD_SHORT_LABELS[config.method]} · v${config.version} · ${config.enabled ? 'вкл' : 'выкл'}`,
      `   ${actorName(config.createdBy)}: ${changes.length === 0 ? 'без изменений' : changes.join('; ')}`,
    );
  }
  return lines.join('\n');
}

export function rateHistoryText(
  rates: Array<
    ManualExchangeRate & {
      createdBy: Pick<User, 'username' | 'firstName' | 'lastName'>;
    }
  >,
  now: Date,
): string {
  if (rates.length === 0) {
    return '<b>🕘 История курсов</b>\n\nКурс ещё ни разу не вводился.';
  }
  const lines = ['<b>🕘 История курсов</b>', '', 'Последние 14 записей:'];
  for (const rate of rates) {
    const status =
      rate.revokedAt !== null
        ? `⛔ отозван ${formatBishkekDate(rate.revokedAt)}`
        : rate.validUntil.getTime() <= now.getTime()
          ? 'истёк'
          : `до ${formatBishkekDate(rate.validUntil)}`;
    lines.push(
      '',
      `${formatBishkekDate(rate.createdAt)} · ${formatRate(rate.rate)} KGS · ${status}`,
      `   ${actorName(rate.createdBy)}${rate.note === null ? '' : ` · «${escapeHtml(rate.note)}»`}`,
    );
  }
  return lines.join('\n');
}
