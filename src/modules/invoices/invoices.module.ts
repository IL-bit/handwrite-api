import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { InvoicesService } from './invoices.service.js';
import { PaymentDetailsProvider } from './payment-details.provider.js';
import {
  EXCHANGE_RATE_PORT,
  MANUAL_USDT_SETTLEMENT_POLICY,
  USDT_SETTLEMENT_POLICY,
} from '../payments/exchange-rate/exchange-rate.port.js';
import { ManualExchangeRateAdapter } from '../payments/exchange-rate/manual-exchange-rate.adapter.js';
import { PaymentSettingsModule } from '../payments/settings/payment-settings.module.js';

@Module({
  imports: [DatabaseModule, PaymentSettingsModule],
  providers: [
    InvoicesService,
    PaymentDetailsProvider,
    {
      provide: EXCHANGE_RATE_PORT,
      useExisting: ManualExchangeRateAdapter,
    },
    {
      provide: USDT_SETTLEMENT_POLICY,
      useValue: MANUAL_USDT_SETTLEMENT_POLICY,
    },
  ],
  exports: [InvoicesService, PaymentDetailsProvider],
})
export class InvoicesModule {}
