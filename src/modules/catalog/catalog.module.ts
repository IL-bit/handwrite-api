import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { CatalogAdminService } from './catalog-admin.service.js';
import { CatalogQueryService } from './catalog-query.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [CatalogAdminService, CatalogQueryService],
  exports: [CatalogAdminService, CatalogQueryService],
})
export class CatalogModule {}
