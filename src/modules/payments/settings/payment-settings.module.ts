import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../../database/database.module.js';
import { ManualExchangeRateAdapter } from '../exchange-rate/manual-exchange-rate.adapter.js';
import { ManualExchangeRateService } from './manual-exchange-rate.service.js';
import { PaymentMethodConfigService } from './payment-method-config.service.js';
import { UsdtRateReminderService } from './usdt-rate-reminder.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [
    ManualExchangeRateService,
    ManualExchangeRateAdapter,
    PaymentMethodConfigService,
    UsdtRateReminderService,
  ],
  exports: [
    ManualExchangeRateService,
    ManualExchangeRateAdapter,
    PaymentMethodConfigService,
    UsdtRateReminderService,
  ],
})
export class PaymentSettingsModule {}
