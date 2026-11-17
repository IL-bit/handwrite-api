-- Custom handwriting: PDF template → precheck → setup payment → SFF generation.
-- docs/development/tz-custom-handwriting-template-and-payment-gate.md
-- New enum values are used only by the next migration (separate transaction).

-- AlterEnum
ALTER TYPE "HandwritingPreparationStatus" ADD VALUE 'PRECHECKING';
ALTER TYPE "HandwritingPreparationStatus" ADD VALUE 'AWAITING_PAYMENT';

-- AlterTable
ALTER TABLE "handwriting_preparations" ADD COLUMN     "paid_at" TIMESTAMP(3),
ADD COLUMN     "paid_invoice_id" TEXT,
ADD COLUMN     "template_sent_at" TIMESTAMP(3);

-- AddForeignKey
ALTER TABLE "handwriting_preparations" ADD CONSTRAINT "handwriting_preparations_paid_invoice_id_fkey" FOREIGN KEY ("paid_invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
