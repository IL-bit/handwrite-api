import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { PaymentReviewService } from './payment-review.service.js';
import { PaymentsService } from './payments.service.js';
import {
  APPROVED_USDT_EVIDENCE_POLICY,
  USDT_EVIDENCE_POLICY,
} from './payments.policy.js';
import { PaymentsWorker } from './payments.worker.js';
import { ReceiptValidatorService } from './receipt-validator.service.js';

@Module({
  imports: [DatabaseModule, InvoicesModule, StorageModule],
  providers: [
    PaymentsService,
    PaymentReviewService,
    PaymentsWorker,
    ReceiptValidatorService,
    {
      provide: USDT_EVIDENCE_POLICY,
      useValue: APPROVED_USDT_EVIDENCE_POLICY,
    },
  ],
  exports: [PaymentsService, PaymentReviewService, PaymentsWorker],
  // Screenshots and PDF receipts share the receipt upload limits and retention.
})
export class PaymentsModule {}
