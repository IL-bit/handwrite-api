import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { OrdersService } from './orders.service.js';
import { OwnOrdersPurgeService } from './own-orders-purge.service.js';

@Module({
  imports: [DatabaseModule, StorageModule],
  providers: [OrdersService, OwnOrdersPurgeService],
  exports: [OrdersService, OwnOrdersPurgeService],
})
export class OrdersModule {}
