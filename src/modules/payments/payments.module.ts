import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { PaymentReviewService } from './payment-review.service.js';
import { PaymentsService } from './payments.service.js';
import { USDT_EVIDENCE_POLICY } from './payments.policy.js';
import { PaymentsWorker } from './payments.worker.js';
import { ReceiptValidatorService } from './receipt-validator.service.js';

@Module({
  imports: [DatabaseModule, InvoicesModule, StorageModule],
  providers: [
    PaymentsService,
    PaymentReviewService,
    PaymentsWorker,
    ReceiptValidatorService,
    { provide: USDT_EVIDENCE_POLICY, useValue: null },
  ],
  exports: [PaymentsService, PaymentReviewService, PaymentsWorker],
})
export class PaymentsModule {}
