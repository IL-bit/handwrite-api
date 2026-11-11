CREATE TYPE "PlotterDeviceStatus" AS ENUM ('ENROLLING', 'ACTIVE', 'DISABLED', 'RETIRED');
CREATE TYPE "PlotterDeviceState" AS ENUM ('OFFLINE', 'IDLE', 'CLAIMED', 'RUNNING', 'PAUSED', 'ALARM', 'ERROR');
CREATE TYPE "AgentCredentialStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');
CREATE TYPE "PlotterAssignmentStatus" AS ENUM ('OFFERED', 'CLAIMED', 'DOWNLOADED', 'AWAITING_OPERATOR', 'ARMED', 'START_AUTHORIZED', 'EXECUTING', 'PAUSED', 'COMPLETED', 'FAILED', 'ABORTED', 'RECONCILIATION_REQUIRED');

CREATE TABLE "plotter_devices" (
  "id" TEXT NOT NULL,
  "code" VARCHAR(64) NOT NULL,
  "display_name" VARCHAR(100) NOT NULL,
  "status" "PlotterDeviceStatus" NOT NULL DEFAULT 'ENROLLING',
  "plotter_profile_id" TEXT NOT NULL,
  "plotter_profile_version" INTEGER NOT NULL,
  "agent_version" VARCHAR(64),
  "capabilities" JSONB NOT NULL DEFAULT '{}',
  "last_seen_at" TIMESTAMP(3),
  "last_state" "PlotterDeviceState" NOT NULL DEFAULT 'OFFLINE',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "plotter_devices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "plotter_enrollment_tokens" (
  "id" TEXT NOT NULL,
  "device_id" TEXT NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "token_prefix" VARCHAR(16) NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "used_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "plotter_enrollment_tokens_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "agent_credentials" (
  "id" TEXT NOT NULL,
  "device_id" TEXT NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "token_prefix" VARCHAR(16) NOT NULL,
  "status" "AgentCredentialStatus" NOT NULL DEFAULT 'ACTIVE',
  "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3),
  "last_used_at" TIMESTAMP(3),
  "revoked_at" TIMESTAMP(3),
  "rotated_from_id" TEXT,
  CONSTRAINT "agent_credentials_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "plotter_assignments" (
  "id" TEXT NOT NULL,
  "production_run_id" TEXT NOT NULL,
  "device_id" TEXT NOT NULL,
  "status" "PlotterAssignmentStatus" NOT NULL DEFAULT 'OFFERED',
  "lease_epoch" INTEGER NOT NULL DEFAULT 0,
  "lease_token_hash" CHAR(64),
  "lease_expires_at" TIMESTAMP(3),
  "armed_at" TIMESTAMP(3),
  "armed_expires_at" TIMESTAMP(3),
  "start_authorization_id" VARCHAR(64),
  "start_authorization_expires_at" TIMESTAMP(3),
  "execution_lock_at" TIMESTAMP(3),
  "reconciliation_required_at" TIMESTAMP(3),
  "manifest_artifact_id" TEXT NOT NULL,
  "manifest_checksum" CHAR(64) NOT NULL,
  "plotter_profile_id" TEXT NOT NULL,
  "plotter_profile_version" INTEGER NOT NULL,
  "plotter_profile_checksum" CHAR(64) NOT NULL,
  "claimed_at" TIMESTAMP(3),
  "execution_started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "last_sequence_number" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "plotter_assignments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "plotter_execution_events" (
  "id" TEXT NOT NULL,
  "assignment_id" TEXT NOT NULL,
  "device_id" TEXT NOT NULL,
  "lease_epoch" INTEGER NOT NULL,
  "sequence_number" INTEGER NOT NULL,
  "type" VARCHAR(64) NOT NULL,
  "payload" JSONB NOT NULL,
  "occurred_at_agent" TIMESTAMP(3) NOT NULL,
  "received_at_backend" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "idempotency_key" VARCHAR(191) NOT NULL,
  CONSTRAINT "plotter_execution_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "plotter_devices_code_key" ON "plotter_devices"("code");
CREATE INDEX "plotter_devices_status_last_seen_idx" ON "plotter_devices"("status", "last_seen_at");
CREATE UNIQUE INDEX "plotter_enrollment_tokens_token_hash_key" ON "plotter_enrollment_tokens"("token_hash");
CREATE INDEX "plotter_enrollment_tokens_device_expires_idx" ON "plotter_enrollment_tokens"("device_id", "expires_at");
CREATE UNIQUE INDEX "agent_credentials_token_hash_key" ON "agent_credentials"("token_hash");
CREATE INDEX "agent_credentials_device_status_idx" ON "agent_credentials"("device_id", "status");
CREATE UNIQUE INDEX "plotter_assignments_production_run_key" ON "plotter_assignments"("production_run_id");
CREATE INDEX "plotter_assignments_device_status_created_idx" ON "plotter_assignments"("device_id", "status", "created_at");
CREATE UNIQUE INDEX "plotter_assignments_one_active_per_device_idx" ON "plotter_assignments"("device_id") WHERE "status" IN ('OFFERED', 'CLAIMED', 'DOWNLOADED', 'AWAITING_OPERATOR', 'ARMED', 'START_AUTHORIZED', 'EXECUTING', 'PAUSED', 'RECONCILIATION_REQUIRED');
CREATE UNIQUE INDEX "plotter_execution_events_idempotency_key" ON "plotter_execution_events"("idempotency_key");
CREATE UNIQUE INDEX "plotter_execution_events_assignment_sequence_key" ON "plotter_execution_events"("assignment_id", "sequence_number");
CREATE INDEX "plotter_execution_events_assignment_received_idx" ON "plotter_execution_events"("assignment_id", "received_at_backend");

ALTER TABLE "plotter_devices" ADD CONSTRAINT "plotter_devices_profile_fkey" FOREIGN KEY ("plotter_profile_id") REFERENCES "plotter_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plotter_enrollment_tokens" ADD CONSTRAINT "plotter_enrollment_tokens_device_fkey" FOREIGN KEY ("device_id") REFERENCES "plotter_devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_device_fkey" FOREIGN KEY ("device_id") REFERENCES "plotter_devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_rotated_from_fkey" FOREIGN KEY ("rotated_from_id") REFERENCES "agent_credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plotter_assignments" ADD CONSTRAINT "plotter_assignments_run_fkey" FOREIGN KEY ("production_run_id") REFERENCES "production_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plotter_assignments" ADD CONSTRAINT "plotter_assignments_device_fkey" FOREIGN KEY ("device_id") REFERENCES "plotter_devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plotter_assignments" ADD CONSTRAINT "plotter_assignments_manifest_fkey" FOREIGN KEY ("manifest_artifact_id") REFERENCES "production_artifacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plotter_assignments" ADD CONSTRAINT "plotter_assignments_profile_fkey" FOREIGN KEY ("plotter_profile_id") REFERENCES "plotter_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plotter_execution_events" ADD CONSTRAINT "plotter_execution_events_assignment_fkey" FOREIGN KEY ("assignment_id") REFERENCES "plotter_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "plotter_execution_events" ADD CONSTRAINT "plotter_execution_events_device_fkey" FOREIGN KEY ("device_id") REFERENCES "plotter_devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "plotter_assignments" ADD CONSTRAINT "plotter_assignments_lease_check" CHECK ("lease_epoch" >= 0 AND "last_sequence_number" >= 0);
ALTER TABLE "plotter_assignments" ADD CONSTRAINT "plotter_assignments_execution_lock_check" CHECK ("execution_lock_at" IS NULL OR "status" NOT IN ('OFFERED', 'CLAIMED', 'DOWNLOADED'));
ALTER TABLE "plotter_execution_events" ADD CONSTRAINT "plotter_execution_events_sequence_check" CHECK ("lease_epoch" > 0 AND "sequence_number" > 0);
