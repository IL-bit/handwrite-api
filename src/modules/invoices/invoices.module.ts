import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { InvoicesService } from './invoices.service.js';
import { PaymentDetailsProvider } from './payment-details.provider.js';
import {
  EXCHANGE_RATE_PORT,
  USDT_SETTLEMENT_POLICY,
} from '../payments/exchange-rate/exchange-rate.port.js';
import { DisabledExchangeRateAdapter } from '../payments/exchange-rate/disabled-exchange-rate.adapter.js';

@Module({
  imports: [DatabaseModule],
  providers: [
    InvoicesService,
    PaymentDetailsProvider,
    DisabledExchangeRateAdapter,
    {
      provide: EXCHANGE_RATE_PORT,
      useExisting: DisabledExchangeRateAdapter,
    },
    { provide: USDT_SETTLEMENT_POLICY, useValue: null },
  ],
  exports: [InvoicesService],
})
export class InvoicesModule {}
