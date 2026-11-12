ALTER TYPE "BotSessionState" ADD VALUE IF NOT EXISTS 'CUSTOM_HANDWRITING_WIZARD';

CREATE TYPE "HandwritingPreparationStatus" AS ENUM (
  'AWAITING_UPLOAD',
  'AWAITING_CONFIRMATION',
  'PENDING',
  'PROCESSING',
  'NEEDS_SAMPLES',
  'COMPLETED',
  'FAILED',
  'CANCELLED'
);

CREATE TABLE "handwriting_preparations" (
  "id" TEXT NOT NULL,
  "profile_id" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "status" "HandwritingPreparationStatus" NOT NULL DEFAULT 'AWAITING_UPLOAD',
  "storage_key" VARCHAR(512),
  "sample_sha256" CHAR(64),
  "sample_size_bytes" BIGINT,
  "detected_mime_type" VARCHAR(127),
  "preview" JSONB,
  "missing_glyphs" JSONB,
  "error_code" VARCHAR(64),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "handwriting_preparations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "handwriting_preparations_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "handwriting_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "handwriting_preparations_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "handwriting_preparations_profile_id_key" ON "handwriting_preparations"("profile_id");
CREATE UNIQUE INDEX "handwriting_preparations_storage_key_key" ON "handwriting_preparations"("storage_key");
CREATE INDEX "handwriting_preparations_status_available_at_idx" ON "handwriting_preparations"("status", "available_at");
CREATE INDEX "handwriting_preparations_owner_id_status_idx" ON "handwriting_preparations"("owner_id", "status");

CREATE TABLE "bot_notifications" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "type" VARCHAR(64) NOT NULL,
  "payload" JSONB NOT NULL,
  "idempotency_key" VARCHAR(191) NOT NULL,
  "status" "TelegramNotificationStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "last_error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "bot_notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bot_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "bot_notifications_idempotency_key_key" ON "bot_notifications"("idempotency_key");
CREATE INDEX "bot_notifications_status_available_at_idx" ON "bot_notifications"("status", "available_at");

CREATE TYPE "CatalogIssueSeverity" AS ENUM ('BLOCKING', 'WARNING');
CREATE TYPE "CatalogIssueStatus" AS ENUM ('OPEN', 'RESOLVED');

CREATE TABLE "catalog_issue_states" (
  "fingerprint" CHAR(64) NOT NULL,
  "code" VARCHAR(64) NOT NULL,
  "severity" "CatalogIssueSeverity" NOT NULL,
  "status" "CatalogIssueStatus" NOT NULL DEFAULT 'OPEN',
  "details" JSONB NOT NULL,
  "first_detected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_detected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_notified_at" TIMESTAMP(3),
  "resolved_at" TIMESTAMP(3),
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "catalog_issue_states_pkey" PRIMARY KEY ("fingerprint")
);

CREATE INDEX "catalog_issue_states_status_severity_idx" ON "catalog_issue_states"("status", "severity");
