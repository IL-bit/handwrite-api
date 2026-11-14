-- Make catalog media operationally typed and persist capacity decisions.
ALTER TYPE "BotSessionState" ADD VALUE 'AWAITING_DRAWING_ASSESSMENT' AFTER 'AWAITING_A3_CONFIRMATION';
ALTER TYPE "BotSessionState" ADD VALUE 'AWAITING_CAPACITY_REVIEW' AFTER 'AWAITING_TOOL';

ALTER TABLE "media_types" ADD COLUMN "kind" "OrderMediaType";

-- Only canonical technical codes are unambiguous. Custom rows stay nullable and
-- are surfaced by catalog diagnostics for an administrator to classify.
UPDATE "media_types"
SET "kind" = "code"::"OrderMediaType"
WHERE "code" IN ('SEPARATE_SHEETS', 'CLIENT_NOTEBOOK');

-- Backfill unfinished orders only where the legacy enum maps to exactly one row.
UPDATE "orders" AS o
SET "media_type_id" = candidate.id
FROM (
  SELECT kind, MIN(id) AS id
  FROM "media_types"
  WHERE kind IS NOT NULL
  GROUP BY kind
  HAVING COUNT(*) = 1
) AS candidate
WHERE o."media_type_id" IS NULL
  AND o."media_type" = candidate.kind
  AND o.status IN ('CREATED', 'CONFIGURING', 'AWAITING_PAYMENT');

CREATE TYPE "CapacityReservationStatus" AS ENUM ('HELD', 'CONSUMED', 'RELEASED', 'EXPIRED');
CREATE TYPE "CapacityDecisionStatus" AS ENUM ('FEASIBLE', 'REQUIRES_REVIEW', 'INFEASIBLE', 'UNAVAILABLE');
CREATE TYPE "CapacityReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'ALTERNATIVE_PROPOSED', 'REJECTED', 'CANCELLED');

CREATE TABLE "capacity_reservations" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "urgency" "OrderUrgency" NOT NULL,
  "requested_deadline" TIMESTAMP(3) NOT NULL,
  "estimated_duration_seconds" INTEGER NOT NULL,
  "expected_completion" TIMESTAMP(3) NOT NULL,
  "status" "CapacityReservationStatus" NOT NULL DEFAULT 'HELD',
  "expires_at" TIMESTAMP(3) NOT NULL,
  "estimator_version" VARCHAR(64) NOT NULL,
  "input_snapshot" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "capacity_reservations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "capacity_review_requests" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "status" "CapacityReviewStatus" NOT NULL DEFAULT 'PENDING',
  "decision_status" "CapacityDecisionStatus" NOT NULL,
  "urgency" "OrderUrgency" NOT NULL,
  "requested_deadline" TIMESTAMP(3) NOT NULL,
  "estimated_duration_seconds" INTEGER,
  "estimator_version" VARCHAR(64) NOT NULL,
  "input_snapshot" JSONB NOT NULL,
  "alternative_deadline" TIMESTAMP(3),
  "decision_reason" VARCHAR(500),
  "reviewed_by_user_id" TEXT,
  "reviewed_at" TIMESTAMP(3),
  "idempotency_key" VARCHAR(191) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "capacity_review_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "capacity_reservations_status_expires_at_idx" ON "capacity_reservations"("status", "expires_at");
CREATE INDEX "capacity_reservations_order_id_created_at_idx" ON "capacity_reservations"("order_id", "created_at");
CREATE UNIQUE INDEX "capacity_reservations_one_active_per_order" ON "capacity_reservations"("order_id") WHERE "status" = 'HELD';
CREATE UNIQUE INDEX "capacity_review_requests_idempotency_key_key" ON "capacity_review_requests"("idempotency_key");
CREATE INDEX "capacity_review_requests_status_created_at_idx" ON "capacity_review_requests"("status", "created_at");
CREATE INDEX "capacity_review_requests_order_id_created_at_idx" ON "capacity_review_requests"("order_id", "created_at");

ALTER TABLE "capacity_reservations" ADD CONSTRAINT "capacity_reservations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "capacity_review_requests" ADD CONSTRAINT "capacity_review_requests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "capacity_review_requests" ADD CONSTRAINT "capacity_review_requests_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
