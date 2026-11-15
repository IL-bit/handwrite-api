import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  ManualExchangeRateService,
  MANUAL_RATE_SOURCE,
} from '../settings/manual-exchange-rate.service.js';
import type {
  ExchangeRatePort,
  ExchangeRateQuote,
} from './exchange-rate.port.js';

/**
 * Owner decision 15.11.2026: the KGS/USDT rate is entered by the
 * administrator daily from selected P2P merchants. No automatic P2P parsing.
 */
@Injectable()
export class ManualExchangeRateAdapter implements ExchangeRatePort {
  constructor(private readonly rates: ManualExchangeRateService) {}

  async getKgsPerUsdt(now = new Date()): Promise<ExchangeRateQuote> {
    const rate = await this.rates.getEffective(now);
    if (rate === null) {
      throw new ServiceUnavailableException(
        'USDT exchange rate is unavailable',
      );
    }
    return {
      base: 'KGS',
      quote: 'USDT',
      rate: rate.rate,
      source: MANUAL_RATE_SOURCE,
      observedAt: rate.createdAt,
      fetchedAt: now,
      providerRequestId: rate.id,
      validUntil: rate.validUntil,
    };
  }
}
