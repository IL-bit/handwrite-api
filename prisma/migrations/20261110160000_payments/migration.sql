ALTER TYPE "OrderStatus" ADD VALUE 'PAID' BEFORE 'CANCELLED';
ALTER TYPE "OrderStatus" ADD VALUE 'EXPIRED' BEFORE 'CANCELLED';
ALTER TYPE "OrderFileType" ADD VALUE 'PAYMENT_RECEIPT';
ALTER TYPE "InvoiceKind" ADD VALUE 'SURCHARGE';
ALTER TYPE "InvoiceStatus" ADD VALUE 'ISSUED' BEFORE 'CANCELLED';
ALTER TYPE "InvoiceStatus" ADD VALUE 'PAID' BEFORE 'CANCELLED';
ALTER TYPE "InvoiceStatus" ADD VALUE 'EXPIRED' BEFORE 'CANCELLED';

CREATE TYPE "PaymentMethod" AS ENUM ('BANK_CARD', 'USDT_TRC20');
CREATE TYPE "ExchangeRateConvention" AS ENUM ('KGS_PER_USDT');
CREATE TYPE "PaymentAttemptStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'CONFIRMED', 'REJECTED');
CREATE TYPE "PaymentRejectionReason" AS ENUM ('UNREADABLE_RECEIPT', 'AMOUNT_MISMATCH', 'WRONG_RECIPIENT', 'WRONG_NETWORK', 'TRANSACTION_NOT_FOUND', 'TRANSACTION_ALREADY_USED', 'OTHER');
CREATE TYPE "PricingAdjustmentStatus" AS ENUM ('APPROVED', 'ACCEPTED', 'CANCELLED');
CREATE TYPE "PaymentJobType" AS ENUM ('EXPIRE_INVOICE', 'SEND_INVOICE_MESSAGE', 'SEND_PAYMENT_REVIEW_NOTIFICATION', 'SEND_PAYMENT_RESULT_NOTIFICATION', 'DELETE_TEMPORARY_ORDER_FILE');
CREATE TYPE "PaymentJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

ALTER TABLE "orders"
  ADD COLUMN "payment_hold" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "invoices" DROP CONSTRAINT "invoices_quote_id_fkey";
DROP INDEX "invoices_quote_id_key";
DROP INDEX "invoices_one_draft_per_order";
DROP TRIGGER "invoice_snapshot_immutable" ON "invoices";
DROP FUNCTION protect_invoice_snapshot();
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_amount_check";
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_cancelled_check";

ALTER TABLE "invoices"
  ALTER COLUMN "quote_id" DROP NOT NULL,
  ADD COLUMN "pricing_adjustment_id" TEXT,
  ADD COLUMN "obligation_key" VARCHAR(191),
  ADD COLUMN "replaces_invoice_id" TEXT,
  ADD COLUMN "payment_method" "PaymentMethod",
  ADD COLUMN "amount_usdt" DECIMAL(24,6),
  ADD COLUMN "exchange_rate" DECIMAL(24,8),
  ADD COLUMN "exchange_rate_convention" "ExchangeRateConvention",
  ADD COLUMN "exchange_rate_source" VARCHAR(100),
  ADD COLUMN "exchange_rate_observed_at" TIMESTAMP(3),
  ADD COLUMN "exchange_rate_fixed_at" TIMESTAMP(3),
  ADD COLUMN "exchange_rate_rounding" VARCHAR(64),
  ADD COLUMN "payment_details_snapshot" JSONB,
  ADD COLUMN "issued_at" TIMESTAMP(3),
  ADD COLUMN "expires_at" TIMESTAMP(3),
  ADD COLUMN "paid_at" TIMESTAMP(3),
  ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

UPDATE "invoices"
SET "obligation_key" = 'INITIAL:' || "order_id";

ALTER TABLE "invoices"
  ALTER COLUMN "obligation_key" SET NOT NULL,
  ADD CONSTRAINT "invoices_amount_check" CHECK ("amount_kgs" >= 0 AND ("status" IN ('DRAFT', 'CANCELLED') OR "amount_kgs" > 0)),
  ADD CONSTRAINT "invoices_source_check" CHECK (
    ("kind" = 'INITIAL' AND "quote_id" IS NOT NULL AND "pricing_adjustment_id" IS NULL) OR
    ("kind" = 'SURCHARGE' AND "quote_id" IS NULL AND "pricing_adjustment_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "invoices_expiry_check" CHECK ("expires_at" IS NULL OR ("issued_at" IS NOT NULL AND "expires_at" > "issued_at")),
  ADD CONSTRAINT "invoices_method_fields_check" CHECK (
    ("payment_method" IS NULL AND "amount_usdt" IS NULL AND "exchange_rate" IS NULL AND "exchange_rate_convention" IS NULL AND "exchange_rate_source" IS NULL AND "exchange_rate_observed_at" IS NULL AND "exchange_rate_fixed_at" IS NULL AND "exchange_rate_rounding" IS NULL) OR
    ("payment_method" = 'BANK_CARD' AND "amount_usdt" IS NULL AND "exchange_rate" IS NULL AND "exchange_rate_convention" IS NULL AND "exchange_rate_source" IS NULL AND "exchange_rate_observed_at" IS NULL AND "exchange_rate_fixed_at" IS NULL AND "exchange_rate_rounding" IS NULL) OR
    ("payment_method" = 'USDT_TRC20' AND "amount_usdt" > 0 AND "exchange_rate" > 0 AND "exchange_rate_convention" = 'KGS_PER_USDT' AND "exchange_rate_source" IS NOT NULL AND "exchange_rate_observed_at" IS NOT NULL AND "exchange_rate_fixed_at" IS NOT NULL AND "exchange_rate_rounding" IS NOT NULL)
  ),
  ADD CONSTRAINT "invoices_status_fields_check" CHECK (
    ("status" = 'DRAFT' AND "payment_method" IS NULL AND "payment_details_snapshot" IS NULL AND "issued_at" IS NULL AND "expires_at" IS NULL AND "paid_at" IS NULL AND "cancelled_at" IS NULL) OR
    ("status" = 'ISSUED' AND "payment_method" IS NOT NULL AND "payment_details_snapshot" IS NOT NULL AND "issued_at" IS NOT NULL AND "expires_at" IS NOT NULL AND "paid_at" IS NULL AND "cancelled_at" IS NULL) OR
    ("status" = 'PAID' AND "payment_method" IS NOT NULL AND "payment_details_snapshot" IS NOT NULL AND "issued_at" IS NOT NULL AND "expires_at" IS NOT NULL AND "paid_at" IS NOT NULL AND "cancelled_at" IS NULL) OR
    ("status" = 'EXPIRED' AND "payment_method" IS NOT NULL AND "payment_details_snapshot" IS NOT NULL AND "issued_at" IS NOT NULL AND "expires_at" IS NOT NULL AND "paid_at" IS NULL AND "cancelled_at" IS NULL) OR
    ("status" = 'CANCELLED' AND "paid_at" IS NULL AND "cancelled_at" IS NOT NULL)
  );

CREATE TABLE "pricing_adjustments" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL,
  "order_id" TEXT NOT NULL,
  "obligation_key" VARCHAR(191) NOT NULL,
  "status" "PricingAdjustmentStatus" NOT NULL DEFAULT 'APPROVED',
  "amount_kgs" DECIMAL(18,2) NOT NULL,
  "breakdown" JSONB NOT NULL,
  "reason" VARCHAR(1000) NOT NULL,
  "approved_by_user_id" TEXT NOT NULL,
  "accepted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pricing_adjustments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pricing_adjustments_amount_check" CHECK ("amount_kgs" > 0),
  CONSTRAINT "pricing_adjustments_status_check" CHECK (("status" = 'APPROVED' AND "accepted_at" IS NULL) OR ("status" = 'ACCEPTED' AND "accepted_at" IS NOT NULL) OR "status" = 'CANCELLED')
);

CREATE TABLE "payment_attempts" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL,
  "invoice_id" TEXT NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'SUBMITTED',
  "receipt_file_id" TEXT,
  "transaction_hash" CHAR(64),
  "submitted_amount" DECIMAL(24,6),
  "submitted_currency" VARCHAR(8),
  "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewed_by_user_id" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "rejection_reason_code" "PaymentRejectionReason",
  "rejection_message" VARCHAR(500),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_attempts_amount_check" CHECK ("submitted_amount" IS NULL OR "submitted_amount" > 0),
  CONSTRAINT "payment_attempts_evidence_check" CHECK (("method" = 'BANK_CARD' AND "receipt_file_id" IS NOT NULL AND "transaction_hash" IS NULL) OR ("method" = 'USDT_TRC20' AND "transaction_hash" IS NOT NULL)),
  CONSTRAINT "payment_attempts_review_check" CHECK (
    ("status" IN ('SUBMITTED', 'UNDER_REVIEW') AND "reviewed_by_user_id" IS NULL AND "reviewed_at" IS NULL AND "rejection_reason_code" IS NULL AND "rejection_message" IS NULL) OR
    ("status" = 'CONFIRMED' AND "reviewed_by_user_id" IS NOT NULL AND "reviewed_at" IS NOT NULL AND "rejection_reason_code" IS NULL AND "rejection_message" IS NULL) OR
    ("status" = 'REJECTED' AND "reviewed_by_user_id" IS NOT NULL AND "reviewed_at" IS NOT NULL AND "rejection_reason_code" IS NOT NULL)
  )
);

CREATE TABLE "payment_jobs" (
  "id" TEXT NOT NULL,
  "type" "PaymentJobType" NOT NULL,
  "status" "PaymentJobStatus" NOT NULL DEFAULT 'PENDING',
  "invoice_id" TEXT,
  "payment_attempt_id" TEXT,
  "order_id" TEXT,
  "order_file_id" TEXT,
  "idempotency_key" VARCHAR(191) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "last_error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "payment_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_jobs_attempts_check" CHECK ("attempts" >= 0)
);

CREATE TABLE "outbox_messages" (
  "id" TEXT NOT NULL,
  "event_type" VARCHAR(100) NOT NULL,
  "aggregate_type" VARCHAR(64) NOT NULL,
  "aggregate_id" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "idempotency_key" VARCHAR(191) NOT NULL,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "processed_at" TIMESTAMP(3),
  "last_error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outbox_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outbox_messages_attempts_check" CHECK ("attempts" >= 0)
);

CREATE UNIQUE INDEX "pricing_adjustments_public_id_key" ON "pricing_adjustments"("public_id");
CREATE UNIQUE INDEX "pricing_adjustments_obligation_key_key" ON "pricing_adjustments"("obligation_key");
CREATE INDEX "pricing_adjustments_order_status_idx" ON "pricing_adjustments"("order_id", "status");
CREATE INDEX "invoices_quote_id_idx" ON "invoices"("quote_id");
CREATE INDEX "invoices_status_expires_at_idx" ON "invoices"("status", "expires_at");
CREATE INDEX "invoices_obligation_key_idx" ON "invoices"("obligation_key");
CREATE UNIQUE INDEX "invoices_one_active_per_obligation" ON "invoices"("obligation_key") WHERE "status" IN ('DRAFT', 'ISSUED');
CREATE UNIQUE INDEX "invoices_one_paid_per_obligation" ON "invoices"("obligation_key") WHERE "status" = 'PAID';
CREATE UNIQUE INDEX "payment_attempts_public_id_key" ON "payment_attempts"("public_id");
CREATE INDEX "payment_attempts_invoice_created_idx" ON "payment_attempts"("invoice_id", "created_at");
CREATE INDEX "payment_attempts_status_created_idx" ON "payment_attempts"("status", "created_at");
CREATE UNIQUE INDEX "payment_attempts_one_confirmed_per_invoice" ON "payment_attempts"("invoice_id") WHERE "status" = 'CONFIRMED';
CREATE UNIQUE INDEX "payment_jobs_idempotency_key_key" ON "payment_jobs"("idempotency_key");
CREATE INDEX "payment_jobs_status_available_idx" ON "payment_jobs"("status", "available_at");
CREATE UNIQUE INDEX "outbox_messages_idempotency_key_key" ON "outbox_messages"("idempotency_key");
CREATE INDEX "outbox_messages_processed_available_idx" ON "outbox_messages"("processed_at", "available_at");

ALTER TABLE "pricing_adjustments" ADD CONSTRAINT "pricing_adjustments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pricing_adjustments" ADD CONSTRAINT "pricing_adjustments_approved_by_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "price_quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_pricing_adjustment_id_fkey" FOREIGN KEY ("pricing_adjustment_id") REFERENCES "pricing_adjustments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_replaces_invoice_id_fkey" FOREIGN KEY ("replaces_invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_receipt_file_id_fkey" FOREIGN KEY ("receipt_file_id") REFERENCES "order_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_reviewed_by_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_jobs" ADD CONSTRAINT "payment_jobs_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_jobs" ADD CONSTRAINT "payment_jobs_attempt_id_fkey" FOREIGN KEY ("payment_attempt_id") REFERENCES "payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_jobs" ADD CONSTRAINT "payment_jobs_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_jobs" ADD CONSTRAINT "payment_jobs_order_file_id_fkey" FOREIGN KEY ("order_file_id") REFERENCES "order_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION protect_invoice_snapshot() RETURNS trigger AS $$
BEGIN
  IF NEW."order_id" <> OLD."order_id" OR
     NEW."quote_id" IS DISTINCT FROM OLD."quote_id" OR
     NEW."pricing_adjustment_id" IS DISTINCT FROM OLD."pricing_adjustment_id" OR
     NEW."kind" <> OLD."kind" OR NEW."obligation_key" <> OLD."obligation_key" OR
     NEW."replaces_invoice_id" IS DISTINCT FROM OLD."replaces_invoice_id" OR
     NEW."amount_kgs" <> OLD."amount_kgs" OR NEW."currency" <> OLD."currency" OR
     NEW."price_snapshot" <> OLD."price_snapshot" OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'invoice price snapshot is immutable';
  END IF;

  IF OLD."status" <> 'DRAFT' AND (
     NEW."payment_method" IS DISTINCT FROM OLD."payment_method" OR
     NEW."amount_usdt" IS DISTINCT FROM OLD."amount_usdt" OR
     NEW."exchange_rate" IS DISTINCT FROM OLD."exchange_rate" OR
     NEW."exchange_rate_convention" IS DISTINCT FROM OLD."exchange_rate_convention" OR
     NEW."exchange_rate_source" IS DISTINCT FROM OLD."exchange_rate_source" OR
     NEW."exchange_rate_observed_at" IS DISTINCT FROM OLD."exchange_rate_observed_at" OR
     NEW."exchange_rate_fixed_at" IS DISTINCT FROM OLD."exchange_rate_fixed_at" OR
     NEW."exchange_rate_rounding" IS DISTINCT FROM OLD."exchange_rate_rounding" OR
     NEW."payment_details_snapshot" IS DISTINCT FROM OLD."payment_details_snapshot" OR
     NEW."issued_at" IS DISTINCT FROM OLD."issued_at" OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at") THEN
    RAISE EXCEPTION 'issued invoice payment snapshot is immutable';
  END IF;

  IF NEW."status" <> OLD."status" AND NOT (
    (OLD."status" = 'DRAFT' AND NEW."status" IN ('ISSUED', 'CANCELLED')) OR
    (OLD."status" = 'ISSUED' AND NEW."status" IN ('PAID', 'EXPIRED', 'CANCELLED'))
  ) THEN
    RAISE EXCEPTION 'invalid invoice status transition';
  END IF;
  IF NEW."paid_at" IS DISTINCT FROM OLD."paid_at" AND NOT (
    OLD."status" = 'ISSUED' AND NEW."status" = 'PAID' AND
    OLD."paid_at" IS NULL AND NEW."paid_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'invalid invoice payment timestamp';
  END IF;
  IF NEW."cancelled_at" IS DISTINCT FROM OLD."cancelled_at" AND NOT (
    OLD."status" IN ('DRAFT', 'ISSUED') AND NEW."status" = 'CANCELLED' AND
    OLD."cancelled_at" IS NULL AND NEW."cancelled_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'invalid invoice cancellation timestamp';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "invoice_snapshot_immutable"
BEFORE UPDATE ON "invoices"
FOR EACH ROW EXECUTE FUNCTION protect_invoice_snapshot();

CREATE FUNCTION protect_payment_attempt() RETURNS trigger AS $$
BEGIN
  IF NEW."invoice_id" <> OLD."invoice_id" OR NEW."method" <> OLD."method" OR
     NEW."receipt_file_id" IS DISTINCT FROM OLD."receipt_file_id" OR
     NEW."transaction_hash" IS DISTINCT FROM OLD."transaction_hash" OR
     NEW."submitted_amount" IS DISTINCT FROM OLD."submitted_amount" OR
     NEW."submitted_currency" IS DISTINCT FROM OLD."submitted_currency" OR
     NEW."submitted_at" <> OLD."submitted_at" OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'payment attempt evidence is immutable';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
    (OLD."status" = 'SUBMITTED' AND NEW."status" = 'UNDER_REVIEW') OR
    (OLD."status" = 'UNDER_REVIEW' AND NEW."status" IN ('CONFIRMED', 'REJECTED'))
  ) THEN
    RAISE EXCEPTION 'invalid payment attempt status transition';
  END IF;
  IF NEW."reviewed_by_user_id" IS DISTINCT FROM OLD."reviewed_by_user_id" OR
     NEW."reviewed_at" IS DISTINCT FROM OLD."reviewed_at" OR
     NEW."rejection_reason_code" IS DISTINCT FROM OLD."rejection_reason_code" OR
     NEW."rejection_message" IS DISTINCT FROM OLD."rejection_message" THEN
    IF NOT (OLD."status" = 'UNDER_REVIEW' AND NEW."status" IN ('CONFIRMED', 'REJECTED')) THEN
      RAISE EXCEPTION 'invalid payment review metadata change';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "payment_attempt_immutable"
BEFORE UPDATE ON "payment_attempts"
FOR EACH ROW EXECUTE FUNCTION protect_payment_attempt();
