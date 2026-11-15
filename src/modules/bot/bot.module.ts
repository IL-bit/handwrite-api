import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { UsersModule } from '../users/users.module.js';
import { BotController } from './bot.controller.js';
import { BotService } from './bot.service.js';
import { TelegramAdminGuard } from './guards/telegram-admin.guard.js';
import { TelegramTransport } from './telegram.transport.js';
import { OrdersModule } from '../orders/orders.module.js';
import { DocumentProcessingModule } from '../document-processing/document-processing.module.js';
import { TelegramFileClient } from './telegram-file.client.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { CompilerModule } from '../compiler/compiler.module.js';
import { ProductionModule } from '../production/production.module.js';
import { ArchiveModule } from '../archive/archive.module.js';
import { DeliveryModule } from '../delivery/delivery.module.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { SupportService } from './support.service.js';
import { HandwritingModule } from '../handwriting/handwriting.module.js';
import { PaymentSettingsModule } from '../payments/settings/payment-settings.module.js';
import { CatalogBootstrapModule } from '../catalog/catalog-bootstrap.module.js';

@Module({
  imports: [
    DatabaseModule,
    UsersModule,
    OrdersModule,
    DocumentProcessingModule,
    PricingModule,
    CatalogModule,
    CatalogBootstrapModule,
    CompilerModule,
    ProductionModule,
    ArchiveModule,
    DeliveryModule,
    InvoicesModule,
    PaymentsModule,
    HandwritingModule,
    PaymentSettingsModule,
  ],
  controllers: [BotController],
  providers: [
    BotService,
    TelegramAdminGuard,
    TelegramTransport,
    TelegramFileClient,
    SupportService,
  ],
  exports: [BotService],
})
export class BotModule {}
