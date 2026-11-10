import { Prisma } from '../../../generated/prisma/client.js';
import { assertFreshRate, calculateUsdtAmount } from './exchange-rate.port.js';

describe('USDT settlement calculation', () => {
  const policy = { scale: 6, rounding: 'UP' } as const;

  it('uses KGS_PER_USDT and rounds upward at six decimals', () => {
    expect(
      calculateUsdtAmount(
        new Prisma.Decimal('1000.00'),
        new Prisma.Decimal('87.12345678'),
        policy,
      ).toFixed(6),
    ).toBe('11.477966');
  });

  it('rejects zero or negative inputs', () => {
    expect(() =>
      calculateUsdtAmount(
        new Prisma.Decimal('0'),
        new Prisma.Decimal('87'),
        policy,
      ),
    ).toThrow('INVALID_USDT_CALCULATION_INPUT');
  });

  it('rejects stale and future rates', () => {
    const now = new Date('2026-11-10T10:00:00.000Z');
    const quote = {
      base: 'KGS' as const,
      quote: 'USDT' as const,
      rate: new Prisma.Decimal('87'),
      source: 'TEST_PROVIDER',
      observedAt: new Date('2026-11-10T09:58:00.000Z'),
      fetchedAt: now,
      providerRequestId: null,
    };
    expect(() => assertFreshRate(quote, now, 60)).toThrow(
      'EXCHANGE_RATE_INVALID_OR_STALE',
    );
    expect(() =>
      assertFreshRate(
        { ...quote, observedAt: new Date('2026-11-10T10:00:01.000Z') },
        now,
        60,
      ),
    ).toThrow('EXCHANGE_RATE_INVALID_OR_STALE');
  });
});
