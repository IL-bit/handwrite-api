import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { HandwritingFontProvider } from './handwriting-font.provider.js';
import { HandwritingProcessingEngine } from './handwriting-processing.engine.js';
import { AutomatedHandwritingService } from './automated-handwriting.service.js';

@Module({
  imports: [DatabaseModule, StorageModule, CatalogModule],
  providers: [
    AutomatedHandwritingService,
    HandwritingFontProvider,
    HandwritingProcessingEngine,
  ],
  exports: [AutomatedHandwritingService, HandwritingFontProvider],
})
export class HandwritingModule {}
