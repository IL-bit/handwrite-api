ALTER TYPE "OrderStatus" ADD VALUE 'COMPLETED' AFTER 'READY';

CREATE TYPE "ArchiveStatus" AS ENUM ('QUEUED', 'GENERATING', 'READY', 'DOWNLOADED', 'DELETE_SCHEDULED', 'DELETING', 'DELETED', 'FAILED', 'DELETE_FAILED', 'SUPERSEDED', 'CANCELLED');
CREATE TYPE "ArchiveDownloadStatus" AS ENUM ('STARTED', 'STREAM_COMPLETED', 'CONFIRMED', 'FAILED', 'ABORTED');
CREATE TYPE "ArchiveJobType" AS ENUM ('GENERATE', 'DELETE');
CREATE TYPE "ArchiveJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED');
CREATE TYPE "DeliveryType" AS ENUM ('CLIENT_NOTEBOOK_INTAKE', 'FINAL_DELIVERY');
CREATE TYPE "DeliveryStatus" AS ENUM ('SCHEDULING', 'SCHEDULED', 'HANDED_OVER', 'CONFIRMED', 'CANCELLED');
CREATE TYPE "DeliveryCompletionPolicy" AS ENUM ('ADMIN_ONLY', 'ADMIN_AND_CLIENT');
CREATE TYPE "DeliveryProposalStatus" AS ENUM ('PROPOSED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED');
CREATE TYPE "DeliveryJobType" AS ENUM ('EXPIRE_PROPOSAL', 'SEND_PROPOSAL', 'SEND_REMINDER', 'SEND_HANDOVER_CONFIRMATION_REQUEST');
CREATE TYPE "DeliveryJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED');

ALTER TABLE "production_jobs"
  ADD COLUMN "media_available" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "media_hold_reason" VARCHAR(64);

CREATE TABLE "archives" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "ArchiveStatus" NOT NULL DEFAULT 'QUEUED',
  "source_snapshot" JSONB NOT NULL,
  "source_snapshot_checksum" CHAR(64) NOT NULL,
  "manifest_checksum" CHAR(64),
  "storage_key" VARCHAR(512),
  "sha256" CHAR(64),
  "size_bytes" BIGINT,
  "entry_count" INTEGER,
  "generated_at" TIMESTAMP(3),
  "first_download_started_at" TIMESTAMP(3),
  "first_downloaded_at" TIMESTAMP(3),
  "delete_after" TIMESTAMP(3),
  "deleted_at" TIMESTAMP(3),
  "failure_code" VARCHAR(64),
  "version_lock" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "archives_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "archives_size_entry_count_check" CHECK (("size_bytes" IS NULL OR "size_bytes" >= 0) AND ("entry_count" IS NULL OR "entry_count" >= 1)),
  CONSTRAINT "archives_download_retention_check" CHECK (("first_downloaded_at" IS NULL AND "delete_after" IS NULL) OR ("first_downloaded_at" IS NOT NULL AND "delete_after" = "first_downloaded_at" + INTERVAL '48 hours')),
  CONSTRAINT "archives_deleted_at_check" CHECK ("status" <> 'DELETED' OR "deleted_at" IS NOT NULL)
);

CREATE TABLE "archive_downloads" (
  "id" TEXT NOT NULL,
  "archive_id" TEXT NOT NULL,
  "requested_by_user_id" TEXT NOT NULL,
  "status" "ArchiveDownloadStatus" NOT NULL DEFAULT 'STARTED',
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "stream_completed_at" TIMESTAMP(3),
  "confirmed_at" TIMESTAMP(3),
  "failure_code" VARCHAR(64),
  "request_id" VARCHAR(128) NOT NULL,
  CONSTRAINT "archive_downloads_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "archive_downloads_timestamps_check" CHECK (("stream_completed_at" IS NULL OR "stream_completed_at" >= "started_at") AND ("confirmed_at" IS NULL OR ("stream_completed_at" IS NOT NULL AND "confirmed_at" >= "stream_completed_at")))
);

CREATE TABLE "archive_jobs" (
  "id" TEXT NOT NULL,
  "archive_id" TEXT NOT NULL,
  "type" "ArchiveJobType" NOT NULL,
  "status" "ArchiveJobStatus" NOT NULL DEFAULT 'PENDING',
  "idempotency_key" VARCHAR(191) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "last_error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "archive_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "deliveries" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "type" "DeliveryType" NOT NULL DEFAULT 'FINAL_DELIVERY',
  "status" "DeliveryStatus" NOT NULL DEFAULT 'SCHEDULING',
  "accepted_proposal_id" TEXT,
  "handed_over_at" TIMESTAMP(3),
  "admin_confirmed_at" TIMESTAMP(3),
  "client_confirmed_at" TIMESTAMP(3),
  "completion_policy" "DeliveryCompletionPolicy" NOT NULL,
  "completion_rule_version" INTEGER NOT NULL,
  "handed_over_by_user_id" TEXT,
  "notebook_description" VARCHAR(200),
  "intake_confirmed_at" TIMESTAMP(3),
  "intake_confirmed_by_id" TEXT,
  "notebook_returned_at" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "deliveries_completion_check" CHECK ("status" <> 'CONFIRMED' OR "admin_confirmed_at" IS NOT NULL)
);

CREATE TABLE "delivery_proposals" (
  "id" TEXT NOT NULL,
  "delivery_id" TEXT NOT NULL,
  "sequence_number" INTEGER NOT NULL,
  "status" "DeliveryProposalStatus" NOT NULL DEFAULT 'PROPOSED',
  "location" VARCHAR(300) NOT NULL,
  "starts_at" TIMESTAMP(3) NOT NULL,
  "ends_at" TIMESTAMP(3) NOT NULL,
  "timezone" VARCHAR(64) NOT NULL,
  "client_response_message" VARCHAR(500),
  "proposed_by_user_id" TEXT NOT NULL,
  "responded_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "delivery_proposals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "delivery_proposals_interval_check" CHECK ("starts_at" < "ends_at" AND "expires_at" <= "starts_at"),
  CONSTRAINT "delivery_proposals_sequence_check" CHECK ("sequence_number" >= 1)
);

CREATE TABLE "delivery_jobs" (
  "id" TEXT NOT NULL,
  "delivery_id" TEXT NOT NULL,
  "proposal_id" TEXT,
  "proposal_version" INTEGER,
  "type" "DeliveryJobType" NOT NULL,
  "status" "DeliveryJobStatus" NOT NULL DEFAULT 'PENDING',
  "idempotency_key" VARCHAR(191) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "last_error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "delivery_jobs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "archives_order_id_version_key" ON "archives"("order_id", "version");
CREATE UNIQUE INDEX "archives_storage_key_key" ON "archives"("storage_key");
CREATE INDEX "archives_order_snapshot_checksum_idx" ON "archives"("order_id", "source_snapshot_checksum");
CREATE INDEX "archives_status_delete_after_idx" ON "archives"("status", "delete_after");
CREATE INDEX "archives_order_id_created_at_idx" ON "archives"("order_id", "created_at");
CREATE UNIQUE INDEX "archive_downloads_request_id_key" ON "archive_downloads"("request_id");
CREATE INDEX "archive_downloads_archive_id_status_idx" ON "archive_downloads"("archive_id", "status");
CREATE UNIQUE INDEX "archive_jobs_idempotency_key_key" ON "archive_jobs"("idempotency_key");
CREATE INDEX "archive_jobs_status_available_at_idx" ON "archive_jobs"("status", "available_at");
CREATE INDEX "archive_jobs_archive_id_type_idx" ON "archive_jobs"("archive_id", "type");
CREATE UNIQUE INDEX "deliveries_accepted_proposal_id_key" ON "deliveries"("accepted_proposal_id");
CREATE UNIQUE INDEX "deliveries_order_id_type_key" ON "deliveries"("order_id", "type");
CREATE INDEX "deliveries_status_updated_at_idx" ON "deliveries"("status", "updated_at");
CREATE UNIQUE INDEX "delivery_proposals_delivery_id_sequence_number_key" ON "delivery_proposals"("delivery_id", "sequence_number");
CREATE INDEX "delivery_proposals_delivery_id_status_idx" ON "delivery_proposals"("delivery_id", "status");
CREATE INDEX "delivery_proposals_status_expires_at_idx" ON "delivery_proposals"("status", "expires_at");
CREATE UNIQUE INDEX "delivery_proposals_one_active_per_delivery_idx" ON "delivery_proposals"("delivery_id") WHERE "status" IN ('PROPOSED', 'ACCEPTED');
CREATE UNIQUE INDEX "delivery_jobs_idempotency_key_key" ON "delivery_jobs"("idempotency_key");
CREATE INDEX "delivery_jobs_status_available_at_idx" ON "delivery_jobs"("status", "available_at");
CREATE INDEX "delivery_jobs_delivery_id_type_idx" ON "delivery_jobs"("delivery_id", "type");

ALTER TABLE "archives" ADD CONSTRAINT "archives_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "archive_downloads" ADD CONSTRAINT "archive_downloads_archive_id_fkey" FOREIGN KEY ("archive_id") REFERENCES "archives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "archive_downloads" ADD CONSTRAINT "archive_downloads_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "archive_jobs" ADD CONSTRAINT "archive_jobs_archive_id_fkey" FOREIGN KEY ("archive_id") REFERENCES "archives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_handed_over_by_user_id_fkey" FOREIGN KEY ("handed_over_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_intake_confirmed_by_id_fkey" FOREIGN KEY ("intake_confirmed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_proposals" ADD CONSTRAINT "delivery_proposals_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_proposals" ADD CONSTRAINT "delivery_proposals_proposed_by_user_id_fkey" FOREIGN KEY ("proposed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_accepted_proposal_id_fkey" FOREIGN KEY ("accepted_proposal_id") REFERENCES "delivery_proposals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "delivery_proposals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
