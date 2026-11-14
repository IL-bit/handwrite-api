import { Module } from '@nestjs/common';
import { StorageModule } from '../modules/storage/storage.module.js';
import { CatalogModule } from '../modules/catalog/catalog.module.js';
import { CatalogBootstrapModule } from '../modules/catalog/catalog-bootstrap.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [StorageModule, CatalogModule, CatalogBootstrapModule],
  controllers: [HealthController],
})
export class HealthModule {}
