CREATE TYPE "OrderStatus" AS ENUM ('CREATED', 'CONFIGURING', 'CANCELLED');
CREATE TYPE "OrderUrgency" AS ENUM ('STANDARD', 'EXPRESS');
CREATE TYPE "OrderMediaType" AS ENUM ('SEPARATE_SHEETS', 'CLIENT_NOTEBOOK');
CREATE TYPE "OrderFileType" AS ENUM ('SOURCE_DOCX');
CREATE TYPE "OrderFileStatus" AS ENUM ('PENDING', 'READY', 'QUARANTINED', 'REJECTED', 'DELETED', 'DELETE_FAILED');
CREATE TYPE "DocumentAnalysisStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');
CREATE TYPE "OrderActorKind" AS ENUM ('USER', 'ADMIN', 'SYSTEM');
CREATE TYPE "DocumentJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');
CREATE TYPE "BotSessionState" AS ENUM ('IDLE', 'AWAITING_DEADLINE', 'AWAITING_URGENCY', 'AWAITING_MEDIA', 'AWAITING_DOCUMENT', 'UPLOADING_DOCUMENT', 'AWAITING_A3_CONFIRMATION', 'AWAITING_CANCEL_CONFIRMATION');
CREATE TYPE "TelegramNotificationStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'FAILED');

CREATE TABLE "orders" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL,
  "user_id" TEXT NOT NULL,
  "status" "OrderStatus" NOT NULL DEFAULT 'CREATED',
  "requested_deadline" TIMESTAMP(3),
  "urgency" "OrderUrgency",
  "media_type" "OrderMediaType",
  "a3_risk_accepted_at" TIMESTAMP(3),
  "a3_risk_accepted_analysis_id" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "cancelled_at" TIMESTAMP(3),
  CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "order_files" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "type" "OrderFileType" NOT NULL DEFAULT 'SOURCE_DOCX',
  "original_name" VARCHAR(255) NOT NULL,
  "declared_mime_type" VARCHAR(127) NOT NULL,
  "detected_mime_type" VARCHAR(127) NOT NULL,
  "size_bytes" BIGINT NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "storage_key" VARCHAR(512) NOT NULL,
  "status" "OrderFileStatus" NOT NULL DEFAULT 'PENDING',
  "is_current" BOOLEAN NOT NULL DEFAULT true,
  "delete_after" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMP(3),
  "delete_attempts" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "order_files_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "document_analyses" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "order_file_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "analyzer_version" VARCHAR(64) NOT NULL,
  "renderer_name" VARCHAR(64),
  "renderer_version" VARCHAR(128),
  "status" "DocumentAnalysisStatus" NOT NULL DEFAULT 'PENDING',
  "page_count" INTEGER,
  "paper_sizes" JSONB,
  "content_summary" JSONB,
  "warnings" JSONB,
  "failure_code" VARCHAR(64),
  "started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_analyses_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "order_events" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "type" VARCHAR(64) NOT NULL,
  "actor_kind" "OrderActorKind" NOT NULL,
  "actor_user_id" TEXT,
  "idempotency_key" VARCHAR(191),
  "metadata" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "document_jobs" (
  "id" TEXT NOT NULL,
  "analysis_id" TEXT NOT NULL,
  "status" "DocumentJobStatus" NOT NULL DEFAULT 'PENDING',
  "idempotency_key" VARCHAR(191) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "last_error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "document_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "bot_sessions" (
  "user_id" TEXT NOT NULL,
  "state" "BotSessionState" NOT NULL DEFAULT 'IDLE',
  "order_id" TEXT,
  "return_state" "BotSessionState",
  "expires_at" TIMESTAMP(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "bot_sessions_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "telegram_notifications" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "document_analysis_id" TEXT NOT NULL,
  "type" VARCHAR(64) NOT NULL,
  "status" "TelegramNotificationStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "last_error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "telegram_notifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "orders_public_id_key" ON "orders"("public_id");
CREATE INDEX "orders_user_id_idx" ON "orders"("user_id");
CREATE UNIQUE INDEX "orders_one_active_draft_per_user" ON "orders"("user_id") WHERE "status" IN ('CREATED', 'CONFIGURING');
CREATE UNIQUE INDEX "order_files_storage_key_key" ON "order_files"("storage_key");
CREATE INDEX "order_files_order_id_type_idx" ON "order_files"("order_id", "type");
CREATE UNIQUE INDEX "order_files_one_current_source" ON "order_files"("order_id", "type") WHERE "is_current" = true;
CREATE UNIQUE INDEX "document_analyses_order_file_id_version_key" ON "document_analyses"("order_file_id", "version");
CREATE INDEX "document_analyses_order_id_created_at_idx" ON "document_analyses"("order_id", "created_at");
CREATE UNIQUE INDEX "order_events_idempotency_key_key" ON "order_events"("idempotency_key");
CREATE INDEX "order_events_order_id_created_at_idx" ON "order_events"("order_id", "created_at");
CREATE UNIQUE INDEX "document_jobs_idempotency_key_key" ON "document_jobs"("idempotency_key");
CREATE INDEX "document_jobs_status_available_at_idx" ON "document_jobs"("status", "available_at");
CREATE INDEX "bot_sessions_expires_at_idx" ON "bot_sessions"("expires_at");
CREATE UNIQUE INDEX "telegram_notifications_document_analysis_id_key" ON "telegram_notifications"("document_analysis_id");
CREATE INDEX "telegram_notifications_status_available_at_idx" ON "telegram_notifications"("status", "available_at");

ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_a3_risk_accepted_analysis_id_fkey" FOREIGN KEY ("a3_risk_accepted_analysis_id") REFERENCES "document_analyses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "order_files" ADD CONSTRAINT "order_files_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "document_analyses" ADD CONSTRAINT "document_analyses_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "document_analyses" ADD CONSTRAINT "document_analyses_order_file_id_fkey" FOREIGN KEY ("order_file_id") REFERENCES "order_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "document_jobs" ADD CONSTRAINT "document_jobs_analysis_id_fkey" FOREIGN KEY ("analysis_id") REFERENCES "document_analyses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bot_sessions" ADD CONSTRAINT "bot_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bot_sessions" ADD CONSTRAINT "bot_sessions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "telegram_notifications" ADD CONSTRAINT "telegram_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "telegram_notifications" ADD CONSTRAINT "telegram_notifications_document_analysis_id_fkey" FOREIGN KEY ("document_analysis_id") REFERENCES "document_analyses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
