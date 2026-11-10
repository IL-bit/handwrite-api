ALTER TYPE "OrderStatus" ADD VALUE 'QUEUED';
ALTER TYPE "OrderStatus" ADD VALUE 'IN_PRODUCTION';
ALTER TYPE "OrderStatus" ADD VALUE 'READY';

CREATE TYPE "PlotterProfileStatus" AS ENUM ('DRAFT', 'VERIFIED', 'RETIRED');
CREATE TYPE "ProductionJobKind" AS ENUM ('INITIAL', 'REPRINT_PAGE', 'REPRINT_FULL');
CREATE TYPE "ProductionJobStatus" AS ENUM ('QUEUED', 'COMPILING', 'READY_TO_PRINT', 'PRINTING', 'FINISHED', 'FAILED', 'CANCELLED');
CREATE TYPE "ProductionServiceClass" AS ENUM ('STANDARD', 'EXPRESS');
CREATE TYPE "ProductionArtifactKind" AS ENUM ('NC', 'MANIFEST');
CREATE TYPE "ProductionRunStatus" AS ENUM ('READY', 'RUNNING', 'PAUSED', 'COMPLETED', 'FAILED', 'ABORTED');
CREATE TYPE "ProductionOperationStatus" AS ENUM ('PENDING', 'READY', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED');

CREATE TABLE "plotter_profiles" (
  "id" TEXT NOT NULL,
  "plotter_code" VARCHAR(64) NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "PlotterProfileStatus" NOT NULL DEFAULT 'DRAFT',
  "firmware_name" VARCHAR(64) NOT NULL,
  "firmware_version" VARCHAR(64) NOT NULL,
  "configuration" JSONB NOT NULL,
  "configuration_checksum" CHAR(64) NOT NULL,
  "verified_by_user_id" TEXT,
  "verified_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "plotter_profiles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "production_jobs" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL,
  "order_id" TEXT NOT NULL,
  "kind" "ProductionJobKind" NOT NULL DEFAULT 'INITIAL',
  "status" "ProductionJobStatus" NOT NULL DEFAULT 'QUEUED',
  "compilation_id" TEXT,
  "plotter_profile_id" TEXT,
  "plotter_profile_version" INTEGER,
  "plotter_profile_checksum" CHAR(64),
  "requested_deadline" TIMESTAMP(3),
  "service_class" "ProductionServiceClass" NOT NULL,
  "estimated_duration_seconds" INTEGER,
  "payment_hold" BOOLEAN NOT NULL DEFAULT false,
  "manual_rank" INTEGER,
  "manual_rank_reason" VARCHAR(500),
  "reprint_page_number" INTEGER,
  "reprint_reason" VARCHAR(500),
  "is_mandatory" BOOLEAN NOT NULL DEFAULT true,
  "failure_code" VARCHAR(64),
  "failure_reason" VARCHAR(500),
  "idempotency_key" VARCHAR(191) NOT NULL,
  "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "cancelled_at" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "production_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "production_artifacts" (
  "id" TEXT NOT NULL,
  "production_job_id" TEXT NOT NULL,
  "compilation_id" TEXT NOT NULL,
  "kind" "ProductionArtifactKind" NOT NULL,
  "page_number" INTEGER,
  "tool_id" TEXT,
  "storage_key" VARCHAR(512) NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "size_bytes" BIGINT NOT NULL,
  "line_count" INTEGER NOT NULL,
  "media_type" VARCHAR(127) NOT NULL,
  "generator_version" VARCHAR(64) NOT NULL,
  "metadata" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "production_artifacts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "production_runs" (
  "id" TEXT NOT NULL,
  "production_job_id" TEXT NOT NULL,
  "attempt_number" INTEGER NOT NULL,
  "status" "ProductionRunStatus" NOT NULL DEFAULT 'READY',
  "checklist_snapshot" JSONB NOT NULL,
  "plotter_profile_checksum" CHAR(64) NOT NULL,
  "started_by_user_id" TEXT NOT NULL,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  "failure_code" VARCHAR(64),
  "failure_note" VARCHAR(500),
  CONSTRAINT "production_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "production_operations" (
  "id" TEXT NOT NULL,
  "production_run_id" TEXT NOT NULL,
  "sequence_number" INTEGER NOT NULL,
  "page_number" INTEGER NOT NULL,
  "tool_id" TEXT NOT NULL,
  "nc_artifact_id" TEXT NOT NULL,
  "status" "ProductionOperationStatus" NOT NULL DEFAULT 'PENDING',
  "started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "confirmed_by_user_id" TEXT,
  CONSTRAINT "production_operations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "plotter_profiles_plotter_code_version_key" ON "plotter_profiles"("plotter_code", "version");
CREATE UNIQUE INDEX "plotter_profiles_identity_configuration_checksum_key" ON "plotter_profiles"("plotter_code", "firmware_name", "firmware_version", "configuration_checksum");
CREATE INDEX "plotter_profiles_plotter_code_status_version_idx" ON "plotter_profiles"("plotter_code", "status", "version");
CREATE UNIQUE INDEX "plotter_profiles_one_verified_per_plotter_idx" ON "plotter_profiles"("plotter_code") WHERE "status" = 'VERIFIED';
CREATE UNIQUE INDEX "production_jobs_public_id_key" ON "production_jobs"("public_id");
CREATE UNIQUE INDEX "production_jobs_idempotency_key_key" ON "production_jobs"("idempotency_key");
CREATE INDEX "production_jobs_status_queued_at_idx" ON "production_jobs"("status", "queued_at");
CREATE INDEX "production_jobs_order_id_created_at_idx" ON "production_jobs"("order_id", "created_at");
CREATE UNIQUE INDEX "production_artifacts_storage_key_key" ON "production_artifacts"("storage_key");
CREATE UNIQUE INDEX "production_artifacts_job_kind_page_tool_key" ON "production_artifacts"("production_job_id", "kind", "page_number", "tool_id");
CREATE UNIQUE INDEX "production_artifacts_one_manifest_per_job_idx" ON "production_artifacts"("production_job_id") WHERE "kind" = 'MANIFEST';
CREATE INDEX "production_artifacts_job_kind_page_idx" ON "production_artifacts"("production_job_id", "kind", "page_number");
CREATE UNIQUE INDEX "production_runs_job_attempt_key" ON "production_runs"("production_job_id", "attempt_number");
CREATE UNIQUE INDEX "production_runs_one_active_per_job_idx" ON "production_runs"("production_job_id") WHERE "status" IN ('READY', 'RUNNING', 'PAUSED');
CREATE INDEX "production_runs_job_status_idx" ON "production_runs"("production_job_id", "status");
CREATE UNIQUE INDEX "production_operations_run_sequence_key" ON "production_operations"("production_run_id", "sequence_number");
CREATE INDEX "production_operations_run_status_idx" ON "production_operations"("production_run_id", "status");

ALTER TABLE "plotter_profiles" ADD CONSTRAINT "plotter_profiles_verified_by_user_id_fkey" FOREIGN KEY ("verified_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_jobs" ADD CONSTRAINT "production_jobs_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_jobs" ADD CONSTRAINT "production_jobs_compilation_id_fkey" FOREIGN KEY ("compilation_id") REFERENCES "compilations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_jobs" ADD CONSTRAINT "production_jobs_plotter_profile_id_fkey" FOREIGN KEY ("plotter_profile_id") REFERENCES "plotter_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_artifacts" ADD CONSTRAINT "production_artifacts_production_job_id_fkey" FOREIGN KEY ("production_job_id") REFERENCES "production_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_artifacts" ADD CONSTRAINT "production_artifacts_compilation_id_fkey" FOREIGN KEY ("compilation_id") REFERENCES "compilations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_artifacts" ADD CONSTRAINT "production_artifacts_tool_id_fkey" FOREIGN KEY ("tool_id") REFERENCES "tools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_runs" ADD CONSTRAINT "production_runs_production_job_id_fkey" FOREIGN KEY ("production_job_id") REFERENCES "production_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_runs" ADD CONSTRAINT "production_runs_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_operations" ADD CONSTRAINT "production_operations_production_run_id_fkey" FOREIGN KEY ("production_run_id") REFERENCES "production_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_operations" ADD CONSTRAINT "production_operations_nc_artifact_id_fkey" FOREIGN KEY ("nc_artifact_id") REFERENCES "production_artifacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_operations" ADD CONSTRAINT "production_operations_tool_id_fkey" FOREIGN KEY ("tool_id") REFERENCES "tools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "production_operations" ADD CONSTRAINT "production_operations_confirmed_by_user_id_fkey" FOREIGN KEY ("confirmed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "production_jobs" ADD CONSTRAINT "production_jobs_manual_rank_check" CHECK ("manual_rank" IS NULL OR "manual_rank" > 0);
ALTER TABLE "production_jobs" ADD CONSTRAINT "production_jobs_reprint_scope_check" CHECK (("kind" = 'REPRINT_PAGE' AND "reprint_page_number" IS NOT NULL AND "reprint_page_number" > 0) OR ("kind" <> 'REPRINT_PAGE' AND "reprint_page_number" IS NULL));
ALTER TABLE "production_jobs" ADD CONSTRAINT "production_jobs_profile_snapshot_check" CHECK (("plotter_profile_id" IS NULL AND "plotter_profile_version" IS NULL AND "plotter_profile_checksum" IS NULL) OR ("plotter_profile_id" IS NOT NULL AND "plotter_profile_version" IS NOT NULL AND "plotter_profile_checksum" IS NOT NULL));
ALTER TABLE "production_artifacts" ADD CONSTRAINT "production_artifacts_size_check" CHECK ("size_bytes" > 0 AND "line_count" > 0);
ALTER TABLE "production_artifacts" ADD CONSTRAINT "production_artifacts_scope_check" CHECK (("kind" = 'NC' AND "page_number" IS NOT NULL AND "page_number" > 0 AND "tool_id" IS NOT NULL) OR ("kind" = 'MANIFEST' AND "page_number" IS NULL AND "tool_id" IS NULL));
ALTER TABLE "production_runs" ADD CONSTRAINT "production_runs_attempt_check" CHECK ("attempt_number" > 0);
ALTER TABLE "production_operations" ADD CONSTRAINT "production_operations_sequence_check" CHECK ("sequence_number" > 0 AND "page_number" > 0);

CREATE FUNCTION prevent_verified_plotter_profile_mutation() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'VERIFIED' AND NEW."status" NOT IN ('VERIFIED', 'RETIRED') THEN
    RAISE EXCEPTION 'verified plotter profile can only be retired';
  END IF;
  IF OLD."status" = 'RETIRED' AND NEW."status" <> 'RETIRED' THEN
    RAISE EXCEPTION 'retired plotter profile is terminal';
  END IF;
  IF OLD."status" IN ('VERIFIED', 'RETIRED') AND (
    NEW."plotter_code" IS DISTINCT FROM OLD."plotter_code" OR
    NEW."version" IS DISTINCT FROM OLD."version" OR
    NEW."firmware_name" IS DISTINCT FROM OLD."firmware_name" OR
    NEW."firmware_version" IS DISTINCT FROM OLD."firmware_version" OR
    NEW."configuration" IS DISTINCT FROM OLD."configuration" OR
    NEW."configuration_checksum" IS DISTINCT FROM OLD."configuration_checksum" OR
    NEW."verified_by_user_id" IS DISTINCT FROM OLD."verified_by_user_id" OR
    NEW."verified_at" IS DISTINCT FROM OLD."verified_at"
  ) THEN
    RAISE EXCEPTION 'verified plotter profiles are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "plotter_profiles_immutable_after_verification"
BEFORE UPDATE ON "plotter_profiles"
FOR EACH ROW EXECUTE FUNCTION prevent_verified_plotter_profile_mutation();

CREATE FUNCTION prevent_production_artifact_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'production artifacts are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "production_artifacts_immutable"
BEFORE UPDATE ON "production_artifacts"
FOR EACH ROW EXECUTE FUNCTION prevent_production_artifact_mutation();
