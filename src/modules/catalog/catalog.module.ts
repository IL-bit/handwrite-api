import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { CatalogAdminService } from './catalog-admin.service.js';
import { CatalogQueryService } from './catalog-query.service.js';
import { StorageModule } from '../storage/storage.module.js';
import { CatalogReadinessService } from './catalog-readiness.service.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CatalogPricingAdminService } from './catalog-pricing-admin.service.js';
import { CustomHandwritingService } from './custom-handwriting.service.js';
import { FontSourceAdapter } from './font-source.adapter.js';

@Module({
  imports: [DatabaseModule, StorageModule, PricingModule],
  providers: [
    CatalogAdminService,
    CatalogQueryService,
    CustomHandwritingService,
    CatalogReadinessService,
    CatalogPricingAdminService,
    FontSourceAdapter,
  ],
  exports: [
    CatalogAdminService,
    CatalogQueryService,
    CustomHandwritingService,
    CatalogReadinessService,
    CatalogPricingAdminService,
    FontSourceAdapter,
  ],
})
export class CatalogModule {}
