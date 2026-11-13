-- Persist support conversations, private handwriting source artifacts, and production holds.
ALTER TYPE "OrderStatus" ADD VALUE 'WAITING_FOR_HANDWRITING' AFTER 'PAID';
ALTER TYPE "BotSessionState" ADD VALUE 'AWAITING_SUPPORT_MESSAGE';
ALTER TYPE "BotSessionState" ADD VALUE 'AWAITING_SUPPORT_REPLY';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_HANDWRITING_TTF_UPLOAD';
ALTER TYPE "BotSessionState" ADD VALUE 'ADMIN_HANDWRITING_ASSET_UPLOAD';
ALTER TYPE "HandwritingPreparationStatus" ADD VALUE 'AWAITING_OPERATOR_TTF' AFTER 'AWAITING_CONFIRMATION';
ALTER TYPE "HandwritingPreparationStatus" ADD VALUE 'AWAITING_OPERATOR_REVIEW' AFTER 'AWAITING_OPERATOR_TTF';

CREATE TYPE "ProductionHoldReason" AS ENUM ('HANDWRITING_NOT_READY');
CREATE TYPE "SupportTicketStatus" AS ENUM ('OPEN', 'WAITING_FOR_USER', 'WAITING_FOR_ADMIN', 'CLOSED');
CREATE TYPE "SupportAuthorKind" AS ENUM ('USER', 'ADMIN', 'SYSTEM');
CREATE TYPE "HandwritingSourceKind" AS ENUM ('CLIENT_PDF', 'OPERATOR_TTF');

ALTER TABLE "orders"
  ADD COLUMN "production_hold_reason" "ProductionHoldReason",
  ADD COLUMN "production_hold_at" TIMESTAMP(3);

CREATE TABLE "support_tickets" (
  "id" TEXT NOT NULL,
  "public_id" VARCHAR(32) NOT NULL,
  "user_id" TEXT NOT NULL,
  "order_id" TEXT,
  "status" "SupportTicketStatus" NOT NULL DEFAULT 'OPEN',
  "source_update_id" BIGINT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "closed_at" TIMESTAMP(3),
  CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "support_messages" (
  "id" TEXT NOT NULL,
  "ticket_id" TEXT NOT NULL,
  "author_kind" "SupportAuthorKind" NOT NULL,
  "author_user_id" TEXT,
  "text" VARCHAR(4000) NOT NULL,
  "source_update_id" BIGINT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "handwriting_source_files" (
  "id" TEXT NOT NULL,
  "preparation_id" TEXT NOT NULL,
  "kind" "HandwritingSourceKind" NOT NULL,
  "version" INTEGER NOT NULL,
  "storage_key" VARCHAR(512) NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "size_bytes" BIGINT NOT NULL,
  "detected_mime_type" VARCHAR(127) NOT NULL,
  "page_count" INTEGER,
  "template_version" VARCHAR(32),
  "uploaded_by_user_id" TEXT NOT NULL,
  "delete_after" TIMESTAMP(3),
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "handwriting_source_files_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "support_tickets_public_id_key" ON "support_tickets"("public_id");
CREATE UNIQUE INDEX "support_tickets_source_update_id_key" ON "support_tickets"("source_update_id");
CREATE INDEX "support_tickets_user_id_status_updated_at_idx" ON "support_tickets"("user_id", "status", "updated_at");
CREATE INDEX "support_tickets_status_updated_at_idx" ON "support_tickets"("status", "updated_at");
CREATE UNIQUE INDEX "support_messages_source_update_id_key" ON "support_messages"("source_update_id");
CREATE INDEX "support_messages_ticket_id_created_at_idx" ON "support_messages"("ticket_id", "created_at");
CREATE UNIQUE INDEX "handwriting_source_files_storage_key_key" ON "handwriting_source_files"("storage_key");
CREATE UNIQUE INDEX "handwriting_source_files_preparation_id_kind_version_key" ON "handwriting_source_files"("preparation_id", "kind", "version");
CREATE INDEX "handwriting_source_files_preparation_id_kind_created_at_idx" ON "handwriting_source_files"("preparation_id", "kind", "created_at");
CREATE INDEX "handwriting_source_files_delete_after_deleted_at_idx" ON "handwriting_source_files"("delete_after", "deleted_at");

ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "handwriting_source_files" ADD CONSTRAINT "handwriting_source_files_preparation_id_fkey" FOREIGN KEY ("preparation_id") REFERENCES "handwriting_preparations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "handwriting_source_files" ADD CONSTRAINT "handwriting_source_files_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
