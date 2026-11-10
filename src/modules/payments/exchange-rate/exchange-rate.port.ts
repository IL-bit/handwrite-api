import { Prisma } from '../../../generated/prisma/client.js';

export const EXCHANGE_RATE_PORT = Symbol('EXCHANGE_RATE_PORT');
export const USDT_SETTLEMENT_POLICY = Symbol('USDT_SETTLEMENT_POLICY');

export interface ExchangeRateQuote {
  base: 'KGS';
  quote: 'USDT';
  rate: Prisma.Decimal;
  source: string;
  observedAt: Date;
  fetchedAt: Date;
  providerRequestId: string | null;
}

export interface ExchangeRatePort {
  getKgsPerUsdt(): Promise<ExchangeRateQuote>;
}

export interface UsdtSettlementPolicy {
  scale: 6;
  rounding: 'UP';
  maxRateAgeSeconds: number;
}

export function calculateUsdtAmount(
  amountKgs: Prisma.Decimal,
  rate: Prisma.Decimal,
  policy: Pick<UsdtSettlementPolicy, 'scale' | 'rounding'>,
): Prisma.Decimal {
  if (!amountKgs.gt(0) || !rate.gt(0)) {
    throw new Error('INVALID_USDT_CALCULATION_INPUT');
  }
  if (policy.scale !== 6 || policy.rounding !== 'UP') {
    throw new Error('UNSUPPORTED_USDT_ROUNDING_POLICY');
  }
  return amountKgs
    .div(rate)
    .toDecimalPlaces(policy.scale, Prisma.Decimal.ROUND_UP);
}

export function assertFreshRate(
  rate: ExchangeRateQuote,
  now: Date,
  maxAgeSeconds: number,
): void {
  if (
    rate.base !== 'KGS' ||
    rate.quote !== 'USDT' ||
    !rate.rate.gt(0) ||
    !Number.isSafeInteger(maxAgeSeconds) ||
    maxAgeSeconds <= 0 ||
    rate.observedAt > now ||
    now.getTime() - rate.observedAt.getTime() > maxAgeSeconds * 1000
  ) {
    throw new Error('EXCHANGE_RATE_INVALID_OR_STALE');
  }
}
