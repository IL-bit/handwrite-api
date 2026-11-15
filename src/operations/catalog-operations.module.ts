import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from '../config/env.validation.js';
import { CatalogBootstrapModule } from '../modules/catalog/catalog-bootstrap.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    CatalogBootstrapModule,
  ],
})
export class CatalogOperationsModule {}
