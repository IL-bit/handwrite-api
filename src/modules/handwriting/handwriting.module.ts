import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { HandwritingFontProvider } from './handwriting-font.provider.js';
import { HandwritingProcessingEngine } from './handwriting-processing.engine.js';
import { AutomatedHandwritingService } from './automated-handwriting.service.js';
import { HandwritingSetupPaymentHandler } from './handwriting-setup-payment.handler.js';

@Module({
  imports: [DatabaseModule, StorageModule, CatalogModule],
  providers: [
    AutomatedHandwritingService,
    HandwritingFontProvider,
    HandwritingProcessingEngine,
    HandwritingSetupPaymentHandler,
  ],
  exports: [
    AutomatedHandwritingService,
    HandwritingFontProvider,
    HandwritingSetupPaymentHandler,
  ],
})
export class HandwritingModule {}
