CREATE TYPE "HandwritingAssetStatus" AS ENUM ('ACTIVE', 'RETIRED');
CREATE TYPE "CompilerConfigurationStatus" AS ENUM ('ACTIVE', 'RETIRED');
CREATE TYPE "CompilationStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');
CREATE TYPE "CompilationArtifactKind" AS ENUM ('NORMALIZED_DOCUMENT', 'PAGE_LAYOUT', 'VECTOR_LAYER', 'TOOLPATH', 'SVG_PREVIEW', 'MANIFEST');
CREATE TYPE "CompilationJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED');

CREATE TABLE "handwriting_assets" (
  "id" TEXT NOT NULL,
  "profile_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "schema_version" INTEGER NOT NULL,
  "status" "HandwritingAssetStatus" NOT NULL DEFAULT 'ACTIVE',
  "data" JSONB NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "handwriting_assets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "handwriting_assets_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "handwriting_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "handwriting_assets_version_check" CHECK ("version" > 0),
  CONSTRAINT "handwriting_assets_schema_version_check" CHECK ("schema_version" > 0)
);

CREATE UNIQUE INDEX "handwriting_assets_profile_id_version_key" ON "handwriting_assets"("profile_id", "version");
CREATE INDEX "handwriting_assets_profile_id_status_version_idx" ON "handwriting_assets"("profile_id", "status", "version");
CREATE UNIQUE INDEX "handwriting_assets_one_active_per_profile" ON "handwriting_assets"("profile_id") WHERE "status" = 'ACTIVE';

CREATE TABLE "compiler_configuration_versions" (
  "id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "schema_version" INTEGER NOT NULL,
  "status" "CompilerConfigurationStatus" NOT NULL DEFAULT 'ACTIVE',
  "configuration" JSONB NOT NULL,
  "checksum" CHAR(64) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "compiler_configuration_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compiler_configuration_versions_version_key" UNIQUE ("version"),
  CONSTRAINT "compiler_configuration_versions_version_check" CHECK ("version" > 0),
  CONSTRAINT "compiler_configuration_versions_schema_version_check" CHECK ("schema_version" > 0)
);

CREATE INDEX "compiler_configuration_versions_status_version_idx" ON "compiler_configuration_versions"("status", "version");
CREATE UNIQUE INDEX "compiler_configuration_versions_one_active" ON "compiler_configuration_versions"((1)) WHERE "status" = 'ACTIVE';

INSERT INTO "compiler_configuration_versions" (
  "id", "version", "schema_version", "status", "configuration", "checksum"
) VALUES (
  'compiler-config-v1',
  1,
  1,
  'ACTIVE',
  '{"schemaVersion":1,"numericPrecision":4,"supportedPaperSizes":[{"name":"A4","width":210,"height":297},{"name":"A3","width":297,"height":420}],"layout":{"lineHeightMm":7,"paragraphSpacingMm":3,"headingSpacingMm":4,"wordSpacingMm":2.4},"optimizer":{"operationBudget":100000,"joinToleranceMm":0.01},"simulation":{"drawSpeedMmPerSecond":20,"travelSpeedMmPerSecond":50,"penLiftSeconds":0.2,"toolChangeSeconds":15,"pageHandlingSeconds":10},"preview":{"maxElements":250000,"maxPoints":1000000,"maxBytes":10000000}}'::jsonb,
  'ae20b74e9f191b26a89c40060a246e7ff4ae78494a68ac9b9874665c9b645b92'
);

CREATE TABLE "compilations" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "source_file_id" TEXT NOT NULL,
  "document_analysis_id" TEXT NOT NULL,
  "handwriting_profile_id" TEXT NOT NULL,
  "handwriting_asset_id" TEXT NOT NULL,
  "compiler_configuration_id" TEXT NOT NULL,
  "requested_by_user_id" TEXT NOT NULL,
  "status" "CompilationStatus" NOT NULL DEFAULT 'QUEUED',
  "input_snapshot" JSONB NOT NULL,
  "input_checksum" CHAR(64) NOT NULL,
  "compiler_version" VARCHAR(64) NOT NULL,
  "configuration_version" INTEGER NOT NULL,
  "statistics" JSONB,
  "warnings" JSONB,
  "result" JSONB,
  "failure_code" VARCHAR(64),
  "failure_details" JSONB,
  "started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "compilations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compilations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilations_source_file_id_fkey" FOREIGN KEY ("source_file_id") REFERENCES "order_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilations_document_analysis_id_fkey" FOREIGN KEY ("document_analysis_id") REFERENCES "document_analyses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilations_handwriting_profile_id_fkey" FOREIGN KEY ("handwriting_profile_id") REFERENCES "handwriting_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilations_handwriting_asset_id_fkey" FOREIGN KEY ("handwriting_asset_id") REFERENCES "handwriting_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilations_compiler_configuration_id_fkey" FOREIGN KEY ("compiler_configuration_id") REFERENCES "compiler_configuration_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilations_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilations_configuration_version_check" CHECK ("configuration_version" > 0)
);

CREATE INDEX "compilations_order_id_created_at_idx" ON "compilations"("order_id", "created_at");
CREATE INDEX "compilations_status_created_at_idx" ON "compilations"("status", "created_at");
CREATE INDEX "compilations_input_checksum_compiler_version_configuration_version_idx" ON "compilations"("input_checksum", "compiler_version", "configuration_version");
CREATE UNIQUE INDEX "compilations_one_active_per_order" ON "compilations"("order_id") WHERE "status" IN ('QUEUED', 'RUNNING');

CREATE TABLE "compilation_artifacts" (
  "id" TEXT NOT NULL,
  "compilation_id" TEXT NOT NULL,
  "kind" "CompilationArtifactKind" NOT NULL,
  "page_number" INTEGER,
  "tool_id" TEXT,
  "storage_key" VARCHAR(512) NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "size_bytes" BIGINT NOT NULL,
  "media_type" VARCHAR(127) NOT NULL,
  "schema_version" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "compilation_artifacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compilation_artifacts_storage_key_key" UNIQUE ("storage_key"),
  CONSTRAINT "compilation_artifacts_compilation_id_fkey" FOREIGN KEY ("compilation_id") REFERENCES "compilations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilation_artifacts_tool_id_fkey" FOREIGN KEY ("tool_id") REFERENCES "tools"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilation_artifacts_page_number_check" CHECK ("page_number" IS NULL OR "page_number" > 0),
  CONSTRAINT "compilation_artifacts_size_bytes_check" CHECK ("size_bytes" > 0),
  CONSTRAINT "compilation_artifacts_schema_version_check" CHECK ("schema_version" > 0)
);

CREATE INDEX "compilation_artifacts_compilation_id_kind_page_number_idx" ON "compilation_artifacts"("compilation_id", "kind", "page_number");
CREATE INDEX "compilation_artifacts_tool_id_idx" ON "compilation_artifacts"("tool_id");

CREATE TABLE "compilation_jobs" (
  "id" TEXT NOT NULL,
  "compilation_id" TEXT NOT NULL,
  "status" "CompilationJobStatus" NOT NULL DEFAULT 'PENDING',
  "idempotency_key" VARCHAR(191) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMP(3),
  "heartbeat_at" TIMESTAMP(3),
  "last_error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "compilation_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compilation_jobs_compilation_id_key" UNIQUE ("compilation_id"),
  CONSTRAINT "compilation_jobs_idempotency_key_key" UNIQUE ("idempotency_key"),
  CONSTRAINT "compilation_jobs_compilation_id_fkey" FOREIGN KEY ("compilation_id") REFERENCES "compilations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "compilation_jobs_attempts_check" CHECK ("attempts" >= 0)
);

CREATE INDEX "compilation_jobs_status_available_at_idx" ON "compilation_jobs"("status", "available_at");

CREATE FUNCTION protect_compilation_input() RETURNS trigger AS $$
BEGIN
  IF NEW."order_id" <> OLD."order_id"
     OR NEW."source_file_id" <> OLD."source_file_id"
     OR NEW."document_analysis_id" <> OLD."document_analysis_id"
     OR NEW."handwriting_profile_id" <> OLD."handwriting_profile_id"
     OR NEW."handwriting_asset_id" <> OLD."handwriting_asset_id"
     OR NEW."compiler_configuration_id" <> OLD."compiler_configuration_id"
     OR NEW."input_snapshot" <> OLD."input_snapshot"
     OR NEW."input_checksum" <> OLD."input_checksum"
     OR NEW."compiler_version" <> OLD."compiler_version"
     OR NEW."configuration_version" <> OLD."configuration_version" THEN
    RAISE EXCEPTION 'compilation input snapshot is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "compilations_input_immutable"
BEFORE UPDATE ON "compilations"
FOR EACH ROW EXECUTE FUNCTION protect_compilation_input();

CREATE FUNCTION protect_handwriting_asset() RETURNS trigger AS $$
BEGIN
  IF NEW."profile_id" <> OLD."profile_id"
     OR NEW."version" <> OLD."version"
     OR NEW."schema_version" <> OLD."schema_version"
     OR NEW."data" <> OLD."data"
     OR NEW."sha256" <> OLD."sha256"
     OR (OLD."status" = 'RETIRED' AND NEW."status" <> OLD."status") THEN
    RAISE EXCEPTION 'handwriting asset content is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "handwriting_assets_immutable"
BEFORE UPDATE ON "handwriting_assets"
FOR EACH ROW EXECUTE FUNCTION protect_handwriting_asset();

CREATE FUNCTION protect_compiler_configuration() RETURNS trigger AS $$
BEGIN
  IF NEW."version" <> OLD."version"
     OR NEW."schema_version" <> OLD."schema_version"
     OR NEW."configuration" <> OLD."configuration"
     OR NEW."checksum" <> OLD."checksum"
     OR (OLD."status" = 'RETIRED' AND NEW."status" <> OLD."status") THEN
    RAISE EXCEPTION 'compiler configuration content is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "compiler_configuration_versions_immutable"
BEFORE UPDATE ON "compiler_configuration_versions"
FOR EACH ROW EXECUTE FUNCTION protect_compiler_configuration();
