import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { InvoicesService } from './invoices.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [InvoicesService],
  exports: [InvoicesService],
})
export class InvoicesModule {}
