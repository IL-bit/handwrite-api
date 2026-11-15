import {
  formatCardNumber,
  maskCardNumber,
  maskCardNumberLong,
  maskWalletAddress,
  normalizeTransactionHash,
  parseManualRate,
  validateCardNumber,
  validateTrc20Address,
} from './payment-details.validation.js';
import { validateEnvironment } from '../../config/env.validation.js';

// USDT TRC20 contract address: a real Base58Check TRON address.
const VALID_TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

describe('card number validation', () => {
  it('accepts spaces and hyphens and returns digits only', () => {
    expect(validateCardNumber('4111 1111-1111 1111')).toEqual({
      ok: true,
      value: '4111111111111111',
    });
  });

  it('rejects a wrong Luhn checksum', () => {
    expect(validateCardNumber('4111111111111112')).toEqual({
      ok: false,
      error: 'CARD_CHECKSUM',
    });
  });

  it('rejects too short, too long and non-digit values', () => {
    for (const value of [
      '41111111111',
      '41111111111111111111',
      '4111abcd11111111',
    ]) {
      expect(validateCardNumber(value)).toEqual({
        ok: false,
        error: 'CARD_FORMAT',
      });
    }
  });

  it('masks and groups numbers', () => {
    expect(maskCardNumber('4111111111111234')).toBe('•••• 1234');
    expect(maskCardNumberLong('4111111111111234')).toBe('•••• •••• •••• 1234');
    expect(formatCardNumber('4169585312345678')).toBe('4169 5853 1234 5678');
  });
});

describe('TRC20 address validation', () => {
  it('accepts a valid TRON Base58Check address', () => {
    expect(validateTrc20Address(` ${VALID_TRON} `)).toEqual({
      ok: true,
      value: VALID_TRON,
    });
  });

  it('rejects a changed character (checksum)', () => {
    const tampered = `${VALID_TRON.slice(0, 10)}${VALID_TRON[10] === 'a' ? 'b' : 'a'}${VALID_TRON.slice(11)}`;
    expect(validateTrc20Address(tampered)).toEqual({
      ok: false,
      error: 'WALLET_CHECKSUM',
    });
  });

  it('rejects addresses outside the TRON network', () => {
    expect(
      validateTrc20Address('0x742d35Cc6634C0532925a3b844Bc454e4438f44e'),
    ).toEqual({ ok: false, error: 'WALLET_FORMAT' });
    // Bitcoin Base58Check address: valid checksum, wrong prefix and length.
    expect(validateTrc20Address('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2')).toEqual({
      ok: false,
      error: 'WALLET_FORMAT',
    });
  });

  it('masks a wallet as TXyZ…9aBc', () => {
    expect(maskWalletAddress(VALID_TRON)).toBe('TR7N…Lj6t');
  });

  it('shares the validators with the env validation', () => {
    const base = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/db',
    };
    expect(() =>
      validateEnvironment({
        ...base,
        USDT_TRC20_WALLET: `${VALID_TRON.slice(0, -1)}u`,
      }),
    ).toThrow('USDT_TRC20_WALLET has an invalid format');
    expect(() =>
      validateEnvironment({ ...base, PAYMENT_CARD_NUMBER: '4111111111111112' }),
    ).toThrow('PAYMENT_CARD_NUMBER has an invalid format');
    expect(
      validateEnvironment({
        ...base,
        PAYMENT_CARD_NUMBER: '4111 1111 1111 1111',
      }).PAYMENT_CARD_NUMBER,
    ).toBe('4111111111111111');
  });
});

describe('transaction hash', () => {
  const hash = 'A'.repeat(64);

  it('accepts 64 hex chars with 0x and spaces, lower-cased', () => {
    expect(normalizeTransactionHash(`  0x${hash} `)).toEqual({
      ok: true,
      value: 'a'.repeat(64),
    });
  });

  it('rejects other lengths and non-hex characters', () => {
    expect(normalizeTransactionHash('a'.repeat(63)).ok).toBe(false);
    expect(normalizeTransactionHash(`${'a'.repeat(63)}g`).ok).toBe(false);
  });
});

describe('manual rate parsing', () => {
  it('accepts comma and dot', () => {
    expect(parseManualRate('89,5')).toEqual({ ok: true, value: '89.5' });
    expect(parseManualRate('89.5')).toEqual({ ok: true, value: '89.5' });
    expect(parseManualRate(' 87.12345678 ')).toEqual({
      ok: true,
      value: '87.12345678',
    });
  });

  it('rejects zero, negative, typos and extra digits', () => {
    expect(parseManualRate('0')).toEqual({ ok: false, error: 'RATE_FORMAT' });
    expect(parseManualRate('-1')).toEqual({ ok: false, error: 'RATE_FORMAT' });
    expect(parseManualRate('8950')).toEqual({ ok: false, error: 'RATE_RANGE' });
    expect(parseManualRate('0.5')).toEqual({ ok: false, error: 'RATE_RANGE' });
    expect(parseManualRate('89.123456789')).toEqual({
      ok: false,
      error: 'RATE_PRECISION',
    });
    expect(parseManualRate('89.5.1')).toEqual({
      ok: false,
      error: 'RATE_FORMAT',
    });
    expect(parseManualRate('89,5 KGS')).toEqual({
      ok: false,
      error: 'RATE_FORMAT',
    });
  });
});
