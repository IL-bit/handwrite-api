import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type {
  ExchangeRatePort,
  ExchangeRateQuote,
} from './exchange-rate.port.js';

@Injectable()
export class DisabledExchangeRateAdapter implements ExchangeRatePort {
  getKgsPerUsdt(): Promise<ExchangeRateQuote> {
    return Promise.reject(
      new ServiceUnavailableException('USDT exchange rate is not configured'),
    );
  }
}
