import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { DeliveryApplicationService } from './delivery-application.service.js';
import { DeliveryWorkerService } from './delivery-worker.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [DeliveryApplicationService, DeliveryWorkerService],
  exports: [DeliveryApplicationService, DeliveryWorkerService],
})
export class DeliveryModule {}
