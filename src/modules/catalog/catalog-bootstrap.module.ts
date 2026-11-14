import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { CompilerModule } from '../compiler/compiler.module.js';
import { CatalogModule } from './catalog.module.js';
import { CatalogBootstrapService } from './catalog-bootstrap.service.js';
import { PricingModule } from '../pricing/pricing.module.js';

@Module({
  imports: [DatabaseModule, CatalogModule, CompilerModule, PricingModule],
  providers: [CatalogBootstrapService],
  exports: [CatalogBootstrapService],
})
export class CatalogBootstrapModule {}
