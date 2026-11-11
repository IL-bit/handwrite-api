import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from '../config/env.validation.js';
import { DatabaseModule } from '../database/database.module.js';
import { StorageModule } from '../modules/storage/storage.module.js';
import { StorageReconciliationService } from './storage-reconciliation.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    DatabaseModule,
    StorageModule,
  ],
  providers: [StorageReconciliationService],
  exports: [StorageReconciliationService],
})
export class StorageReconciliationModule {}
