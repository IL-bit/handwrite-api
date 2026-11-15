import { createHash } from 'node:crypto';

/**
 * Shared validators for payment details. Used by the startup env validation
 * (bootstrap values) and by the admin bot screens, so both paths accept
 * exactly the same values.
 */

export type CardNumberError = 'CARD_FORMAT' | 'CARD_CHECKSUM';
export type Trc20AddressError = 'WALLET_FORMAT' | 'WALLET_CHECKSUM';

export type ValidationResult<T, E extends string> =
  { ok: true; value: T } | { ok: false; error: E };

export const CARD_NUMBER_ERROR_MESSAGES: Record<CardNumberError, string> = {
  CARD_FORMAT: 'Должно быть 12–19 цифр',
  CARD_CHECKSUM: 'Номер не прошёл проверку контрольной суммы',
};

export const TRC20_ADDRESS_ERROR_MESSAGES: Record<Trc20AddressError, string> = {
  WALLET_FORMAT: 'Адрес TRC20 должен содержать 34 символа и начинаться с T',
  WALLET_CHECKSUM:
    'Адрес не прошёл проверку контрольной суммы TRON (Base58Check)',
};

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Removes spaces and hyphens, then checks 12–19 digits and the Luhn sum. */
export function validateCardNumber(
  input: string,
): ValidationResult<string, CardNumberError> {
  const normalized = input.trim().replace(/[\s-]/gu, '');
  if (!/^\d{12,19}$/u.test(normalized)) {
    return { ok: false, error: 'CARD_FORMAT' };
  }
  if (!luhnValid(normalized)) return { ok: false, error: 'CARD_CHECKSUM' };
  return { ok: true, value: normalized };
}

const BASE58_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function decodeBase58(value: string): Buffer | null {
  let number = 0n;
  for (const character of value) {
    const index = BASE58_ALPHABET.indexOf(character);
    if (index < 0) return null;
    number = number * 58n + BigInt(index);
  }
  let hex = number.toString(16);
  if (hex.length % 2 !== 0) hex = `0${hex}`;
  const decoded = hex === '00' ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  const leadingZeroes = /^1*/u.exec(value)?.[0].length ?? 0;
  return Buffer.concat([Buffer.alloc(leadingZeroes), decoded]);
}

function hasValidTronChecksum(wallet: string): boolean {
  const decoded = decodeBase58(wallet);
  if (decoded === null || decoded.length !== 25 || decoded[0] !== 0x41) {
    return false;
  }
  const payload = decoded.subarray(0, 21);
  const expected = decoded.subarray(21);
  const first = createHash('sha256').update(payload).digest();
  const actual = createHash('sha256').update(first).digest().subarray(0, 4);
  return actual.equals(expected);
}

/** TRON mainnet address: Base58Check, version byte 0x41, 34 chars, `T…`. */
export function validateTrc20Address(
  input: string,
): ValidationResult<string, Trc20AddressError> {
  const wallet = input.trim();
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/u.test(wallet)) {
    return { ok: false, error: 'WALLET_FORMAT' };
  }
  if (!hasValidTronChecksum(wallet)) {
    return { ok: false, error: 'WALLET_CHECKSUM' };
  }
  return { ok: true, value: wallet };
}

/** `•••• 1234` — the only card form allowed in audit, history and alerts. */
export function maskCardNumber(cardNumber: string | null | undefined): string {
  if (cardNumber === null || cardNumber === undefined || cardNumber === '') {
    return '—';
  }
  return `•••• ${cardNumber.slice(-4)}`;
}

/** `•••• •••• •••• 1234` for the admin overview screen. */
export function maskCardNumberLong(
  cardNumber: string | null | undefined,
): string {
  if (cardNumber === null || cardNumber === undefined || cardNumber === '') {
    return '—';
  }
  const groups = Math.max(1, Math.ceil(cardNumber.length / 4) - 1);
  return `${Array.from({ length: groups }, () => '••••').join(' ')} ${cardNumber.slice(-4)}`;
}

/** `4169 5853 1234 5678` — full number grouped by four digits. */
export function formatCardNumber(cardNumber: string): string {
  return cardNumber.replace(/(\d{4})(?=\d)/gu, '$1 ');
}

/** `TXyZ…9aBc` — the only wallet form allowed in audit, history and alerts. */
export function maskWalletAddress(wallet: string | null | undefined): string {
  if (wallet === null || wallet === undefined || wallet === '') return '—';
  return `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
}

export type TransactionHashError = 'TXID_FORMAT';

/** 64 hex characters, optional `0x`, surrounding spaces; lower-cased. */
export function normalizeTransactionHash(
  input: string,
): ValidationResult<string, TransactionHashError> {
  let value = input.trim();
  if (/^0x/iu.test(value)) value = value.slice(2);
  if (!/^[a-fA-F0-9]{64}$/u.test(value)) {
    return { ok: false, error: 'TXID_FORMAT' };
  }
  return { ok: true, value: value.toLowerCase() };
}

export type ManualRateError = 'RATE_FORMAT' | 'RATE_PRECISION' | 'RATE_RANGE';

export const MANUAL_RATE_ERROR_MESSAGES: Record<ManualRateError, string> = {
  RATE_FORMAT: 'Отправьте положительное число, например 89.5 или 89,5',
  RATE_PRECISION: 'Допускается не больше 8 знаков после запятой',
  RATE_RANGE:
    'Курс должен быть от 1 до 1000 сомов за 1 USDT — проверьте, нет ли опечатки',
};

export const MANUAL_RATE_MIN = 1;
export const MANUAL_RATE_MAX = 1000;

/**
 * KGS per 1 USDT entered by the administrator. Accepts `.` or `,`, at most 8
 * fraction digits, within 1–1000 (guards against typos such as `8950`).
 * Returns the canonical decimal string.
 */
export function parseManualRate(
  input: string,
): ValidationResult<string, ManualRateError> {
  const value = input.trim().replace(',', '.');
  const match = /^(\d{1,7})(?:\.(\d+))?$/u.exec(value);
  if (match === null) return { ok: false, error: 'RATE_FORMAT' };
  const fraction = match[2] ?? '';
  if (fraction.length > 8) return { ok: false, error: 'RATE_PRECISION' };
  const integer = match[1]!.replace(/^0+(?=\d)/u, '');
  const numeric = Number(`${integer}.${fraction || '0'}`);
  if (!(numeric > 0)) return { ok: false, error: 'RATE_FORMAT' };
  if (numeric < MANUAL_RATE_MIN || numeric > MANUAL_RATE_MAX) {
    return { ok: false, error: 'RATE_RANGE' };
  }
  const trimmedFraction = fraction.replace(/0+$/u, '');
  return {
    ok: true,
    value: trimmedFraction === '' ? integer : `${integer}.${trimmedFraction}`,
  };
}

/** Free text field: trimmed, 1..max characters, `null` when empty. */
export function normalizeFreeText(
  input: string,
  maxLength: number,
  multiline = false,
): ValidationResult<string, 'TEXT_TOO_LONG' | 'TEXT_EMPTY'> {
  const value = multiline
    ? input
        .replace(/\r\n?/gu, '\n')
        .split('\n')
        .map((line) => line.trim())
        .join('\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim()
    : input.trim().replace(/\s+/gu, ' ');
  if (value.length === 0) return { ok: false, error: 'TEXT_EMPTY' };
  if (value.length > maxLength) return { ok: false, error: 'TEXT_TOO_LONG' };
  return { ok: true, value };
}
