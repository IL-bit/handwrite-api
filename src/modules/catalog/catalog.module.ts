import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { CatalogAdminService } from './catalog-admin.service.js';
import { CatalogQueryService } from './catalog-query.service.js';
import { StorageModule } from '../storage/storage.module.js';
import { CustomHandwritingService } from './custom-handwriting.service.js';
import { CatalogReadinessService } from './catalog-readiness.service.js';

@Module({
  imports: [DatabaseModule, StorageModule],
  providers: [
    CatalogAdminService,
    CatalogQueryService,
    CustomHandwritingService,
    CatalogReadinessService,
  ],
  exports: [
    CatalogAdminService,
    CatalogQueryService,
    CustomHandwritingService,
    CatalogReadinessService,
  ],
})
export class CatalogModule {}
