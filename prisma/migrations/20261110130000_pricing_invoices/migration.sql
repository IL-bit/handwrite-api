ALTER TYPE "OrderStatus" ADD VALUE 'AWAITING_PAYMENT' BEFORE 'CANCELLED';

CREATE TYPE "TariffCode" AS ENUM ('BASIC', 'MEDICAL', 'DRAFTING');
CREATE TYPE "IncludedDrawingType" AS ENUM ('SKETCH', 'DRAWING');
CREATE TYPE "ToolType" AS ENUM ('PEN', 'PENCIL');
CREATE TYPE "HandwritingProfileType" AS ENUM ('PRESET', 'CUSTOM');
CREATE TYPE "HandwritingProfileStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE');
CREATE TYPE "ContentCategory" AS ENUM ('MAIN_TEXT', 'HEADINGS', 'LABELS', 'EMPHASIS', 'DRAWINGS');
CREATE TYPE "DrawingType" AS ENUM ('SKETCH', 'DRAWING');
CREATE TYPE "DrawingComplexity" AS ENUM ('SIMPLE', 'MEDIUM', 'COMPLEX');
CREATE TYPE "DrawingAssessmentSource" AS ENUM ('AUTOMATIC', 'ADMIN');
CREATE TYPE "DrawingAssessmentStatus" AS ENUM ('PROPOSED', 'CONFIRMED');
CREATE TYPE "PricingConfigurationStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'RETIRED');
CREATE TYPE "PriceQuoteStatus" AS ENUM ('CALCULATED', 'REQUIRES_REVIEW', 'OFFERED', 'ACCEPTED', 'EXPIRED', 'SUPERSEDED');
CREATE TYPE "InvoiceKind" AS ENUM ('INITIAL');
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'CANCELLED');

CREATE TABLE "tariffs" (
  "id" TEXT NOT NULL,
  "code" "TariffCode" NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tariffs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "tariff_versions" (
  "id" TEXT NOT NULL,
  "tariff_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "display_name" VARCHAR(100) NOT NULL,
  "description" VARCHAR(1000) NOT NULL,
  "price_per_page_kgs" DECIMAL(18,2) NOT NULL,
  "included_drawing_type" "IncludedDrawingType",
  "included_drawing_count" INTEGER NOT NULL DEFAULT 0,
  "valid_from" TIMESTAMP(3) NOT NULL,
  "valid_to" TIMESTAMP(3),
  "created_by_user_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tariff_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tariff_versions_price_check" CHECK ("price_per_page_kgs" >= 0),
  CONSTRAINT "tariff_versions_drawings_check" CHECK ("included_drawing_count" >= 0),
  CONSTRAINT "tariff_versions_drawing_rule_check" CHECK (("included_drawing_count" = 0 AND "included_drawing_type" IS NULL) OR ("included_drawing_count" > 0 AND "included_drawing_type" IS NOT NULL)),
  CONSTRAINT "tariff_versions_interval_check" CHECK ("valid_to" IS NULL OR "valid_to" > "valid_from")
);

CREATE TABLE "tools" (
  "id" TEXT NOT NULL,
  "code" VARCHAR(64) NOT NULL,
  "display_name" VARCHAR(100) NOT NULL,
  "type" "ToolType" NOT NULL,
  "color" VARCHAR(64) NOT NULL,
  "variant" VARCHAR(64),
  "is_active" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tools_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "media_types" (
  "id" TEXT NOT NULL,
  "code" VARCHAR(64) NOT NULL,
  "display_name" VARCHAR(100) NOT NULL,
  "requires_meeting" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT false,
  "metadata" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "media_types_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "handwriting_profiles" (
  "id" TEXT NOT NULL,
  "owner_id" TEXT,
  "type" "HandwritingProfileType" NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "status" "HandwritingProfileStatus" NOT NULL DEFAULT 'DRAFT',
  "format_version" INTEGER NOT NULL,
  "preview_storage_key" VARCHAR(512),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "handwriting_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "handwriting_profiles_owner_check" CHECK (("type" = 'PRESET' AND "owner_id" IS NULL) OR ("type" = 'CUSTOM' AND "owner_id" IS NOT NULL)),
  CONSTRAINT "handwriting_profiles_format_check" CHECK ("format_version" > 0)
);

CREATE TABLE "order_tool_selections" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "analysis_id" TEXT NOT NULL,
  "category" "ContentCategory" NOT NULL,
  "tool_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "order_tool_selections_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "order_drawing_assessments" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "analysis_id" TEXT NOT NULL,
  "stable_key" VARCHAR(191) NOT NULL,
  "drawing_type" "DrawingType" NOT NULL,
  "complexity" "DrawingComplexity" NOT NULL,
  "source" "DrawingAssessmentSource" NOT NULL,
  "status" "DrawingAssessmentStatus" NOT NULL,
  "assessed_by_user_id" TEXT,
  "reason" VARCHAR(1000),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "order_drawing_assessments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "drawing_assessment_admin_reason_check" CHECK ("source" <> 'ADMIN' OR ("assessed_by_user_id" IS NOT NULL AND length(trim(coalesce("reason", ''))) > 0))
);

CREATE TABLE "pricing_configuration_versions" (
  "id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "PricingConfigurationStatus" NOT NULL DEFAULT 'DRAFT',
  "currency" CHAR(3) NOT NULL DEFAULT 'KGS',
  "rules" JSONB NOT NULL,
  "checksum" CHAR(64) NOT NULL,
  "created_by_user_id" TEXT NOT NULL,
  "published_by_user_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "published_at" TIMESTAMP(3),
  CONSTRAINT "pricing_configuration_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pricing_configuration_currency_check" CHECK ("currency" = 'KGS'),
  CONSTRAINT "pricing_configuration_publish_check" CHECK (("status" = 'DRAFT' AND "published_at" IS NULL AND "published_by_user_id" IS NULL) OR ("status" <> 'DRAFT' AND "published_at" IS NOT NULL AND "published_by_user_id" IS NOT NULL))
);

CREATE TABLE "price_quotes" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL,
  "order_id" TEXT NOT NULL,
  "order_version" INTEGER NOT NULL,
  "document_analysis_id" TEXT NOT NULL,
  "pricing_configuration_version_id" TEXT NOT NULL,
  "tariff_version_id" TEXT NOT NULL,
  "status" "PriceQuoteStatus" NOT NULL,
  "inputs" JSONB NOT NULL,
  "breakdown" JSONB NOT NULL,
  "subtotal_kgs" DECIMAL(18,2) NOT NULL,
  "discount_kgs" DECIMAL(18,2) NOT NULL,
  "total_kgs" DECIMAL(18,2) NOT NULL,
  "calculated_at" TIMESTAMP(3) NOT NULL,
  "offered_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3) NOT NULL,
  "accepted_at" TIMESTAMP(3),
  "checksum" CHAR(64) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "price_quotes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "price_quotes_amounts_check" CHECK ("subtotal_kgs" >= 0 AND "discount_kgs" >= 0 AND "total_kgs" >= 0 AND "discount_kgs" <= "subtotal_kgs"),
  CONSTRAINT "price_quotes_expiry_check" CHECK ("expires_at" > "calculated_at")
);

CREATE TABLE "invoices" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL,
  "order_id" TEXT NOT NULL,
  "quote_id" TEXT NOT NULL,
  "kind" "InvoiceKind" NOT NULL DEFAULT 'INITIAL',
  "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  "amount_kgs" DECIMAL(18,2) NOT NULL,
  "currency" CHAR(3) NOT NULL DEFAULT 'KGS',
  "price_snapshot" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cancelled_at" TIMESTAMP(3),
  CONSTRAINT "invoices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invoices_amount_check" CHECK ("amount_kgs" >= 0),
  CONSTRAINT "invoices_currency_check" CHECK ("currency" = 'KGS'),
  CONSTRAINT "invoices_cancelled_check" CHECK (("status" = 'DRAFT' AND "cancelled_at" IS NULL) OR ("status" = 'CANCELLED' AND "cancelled_at" IS NOT NULL))
);

CREATE TABLE "admin_audit_events" (
  "id" TEXT NOT NULL,
  "actor_user_id" TEXT NOT NULL,
  "action" VARCHAR(64) NOT NULL,
  "entity_type" VARCHAR(64) NOT NULL,
  "entity_id" TEXT NOT NULL,
  "metadata" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_audit_events_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "orders" ADD COLUMN "tariff_version_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "handwriting_profile_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "media_type_id" TEXT;

DROP INDEX "orders_one_active_draft_per_user";
CREATE UNIQUE INDEX "orders_one_active_draft_per_user" ON "orders"("user_id") WHERE "status" IN ('CREATED', 'CONFIGURING', 'AWAITING_PAYMENT');

CREATE UNIQUE INDEX "tariffs_code_key" ON "tariffs"("code");
CREATE UNIQUE INDEX "tariff_versions_tariff_id_version_key" ON "tariff_versions"("tariff_id", "version");
CREATE UNIQUE INDEX "tariff_versions_one_current" ON "tariff_versions"("tariff_id") WHERE "valid_to" IS NULL;
CREATE INDEX "tariff_versions_tariff_id_valid_from_idx" ON "tariff_versions"("tariff_id", "valid_from");
CREATE UNIQUE INDEX "tools_code_key" ON "tools"("code");
CREATE INDEX "tools_is_active_sort_order_idx" ON "tools"("is_active", "sort_order");
CREATE UNIQUE INDEX "media_types_code_key" ON "media_types"("code");
CREATE INDEX "media_types_is_active_display_name_idx" ON "media_types"("is_active", "display_name");
CREATE INDEX "handwriting_profiles_type_status_idx" ON "handwriting_profiles"("type", "status");
CREATE INDEX "handwriting_profiles_owner_id_status_idx" ON "handwriting_profiles"("owner_id", "status");
CREATE UNIQUE INDEX "order_tool_selections_order_analysis_category_key" ON "order_tool_selections"("order_id", "analysis_id", "category");
CREATE INDEX "order_tool_selections_tool_id_idx" ON "order_tool_selections"("tool_id");
CREATE UNIQUE INDEX "drawing_assessments_analysis_stable_key" ON "order_drawing_assessments"("analysis_id", "stable_key");
CREATE INDEX "drawing_assessments_status_created_at_idx" ON "order_drawing_assessments"("status", "created_at");
CREATE UNIQUE INDEX "pricing_configuration_versions_version_key" ON "pricing_configuration_versions"("version");
CREATE UNIQUE INDEX "pricing_configuration_one_published" ON "pricing_configuration_versions"((1)) WHERE "status" = 'PUBLISHED';
CREATE INDEX "pricing_configuration_status_version_idx" ON "pricing_configuration_versions"("status", "version");
CREATE UNIQUE INDEX "price_quotes_public_id_key" ON "price_quotes"("public_id");
CREATE UNIQUE INDEX "price_quotes_one_offered_per_order" ON "price_quotes"("order_id") WHERE "status" = 'OFFERED';
CREATE INDEX "price_quotes_order_id_created_at_idx" ON "price_quotes"("order_id", "created_at");
CREATE INDEX "price_quotes_status_expires_at_idx" ON "price_quotes"("status", "expires_at");
CREATE UNIQUE INDEX "invoices_public_id_key" ON "invoices"("public_id");
CREATE UNIQUE INDEX "invoices_quote_id_key" ON "invoices"("quote_id");
CREATE UNIQUE INDEX "invoices_one_draft_per_order" ON "invoices"("order_id") WHERE "status" = 'DRAFT';
CREATE INDEX "invoices_order_id_status_idx" ON "invoices"("order_id", "status");
CREATE INDEX "admin_audit_events_entity_idx" ON "admin_audit_events"("entity_type", "entity_id", "created_at");
CREATE INDEX "admin_audit_events_actor_idx" ON "admin_audit_events"("actor_user_id", "created_at");

ALTER TABLE "tariff_versions" ADD CONSTRAINT "tariff_versions_tariff_id_fkey" FOREIGN KEY ("tariff_id") REFERENCES "tariffs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tariff_versions" ADD CONSTRAINT "tariff_versions_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "handwriting_profiles" ADD CONSTRAINT "handwriting_profiles_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_tool_selections" ADD CONSTRAINT "order_tool_selections_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_tool_selections" ADD CONSTRAINT "order_tool_selections_analysis_id_fkey" FOREIGN KEY ("analysis_id") REFERENCES "document_analyses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_tool_selections" ADD CONSTRAINT "order_tool_selections_tool_id_fkey" FOREIGN KEY ("tool_id") REFERENCES "tools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_drawing_assessments" ADD CONSTRAINT "drawing_assessments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_drawing_assessments" ADD CONSTRAINT "drawing_assessments_analysis_id_fkey" FOREIGN KEY ("analysis_id") REFERENCES "document_analyses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_drawing_assessments" ADD CONSTRAINT "drawing_assessments_actor_id_fkey" FOREIGN KEY ("assessed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pricing_configuration_versions" ADD CONSTRAINT "pricing_configuration_created_by_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pricing_configuration_versions" ADD CONSTRAINT "pricing_configuration_published_by_fkey" FOREIGN KEY ("published_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "price_quotes" ADD CONSTRAINT "price_quotes_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "price_quotes" ADD CONSTRAINT "price_quotes_analysis_id_fkey" FOREIGN KEY ("document_analysis_id") REFERENCES "document_analyses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "price_quotes" ADD CONSTRAINT "price_quotes_pricing_configuration_id_fkey" FOREIGN KEY ("pricing_configuration_version_id") REFERENCES "pricing_configuration_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "price_quotes" ADD CONSTRAINT "price_quotes_tariff_version_id_fkey" FOREIGN KEY ("tariff_version_id") REFERENCES "tariff_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "price_quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "admin_audit_events" ADD CONSTRAINT "admin_audit_events_actor_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_tariff_version_id_fkey" FOREIGN KEY ("tariff_version_id") REFERENCES "tariff_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_handwriting_profile_id_fkey" FOREIGN KEY ("handwriting_profile_id") REFERENCES "handwriting_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_media_type_id_fkey" FOREIGN KEY ("media_type_id") REFERENCES "media_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION prevent_published_pricing_mutation() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'PUBLISHED' THEN
    IF TG_OP = 'DELETE' OR NEW."status" <> 'RETIRED' OR
       NEW."version" <> OLD."version" OR NEW."currency" <> OLD."currency" OR
       NEW."rules" <> OLD."rules" OR NEW."checksum" <> OLD."checksum" OR
       NEW."created_by_user_id" <> OLD."created_by_user_id" OR
       NEW."published_by_user_id" <> OLD."published_by_user_id" OR
       NEW."published_at" <> OLD."published_at" THEN
      RAISE EXCEPTION 'published pricing configuration is immutable';
    END IF;
  ELSIF OLD."status" = 'RETIRED' THEN
    RAISE EXCEPTION 'retired pricing configuration is immutable';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "pricing_configuration_immutable"
BEFORE UPDATE OR DELETE ON "pricing_configuration_versions"
FOR EACH ROW EXECUTE FUNCTION prevent_published_pricing_mutation();

CREATE FUNCTION protect_invoice_snapshot() RETURNS trigger AS $$
BEGIN
  IF NEW."order_id" <> OLD."order_id" OR NEW."quote_id" <> OLD."quote_id" OR
     NEW."kind" <> OLD."kind" OR NEW."amount_kgs" <> OLD."amount_kgs" OR
     NEW."currency" <> OLD."currency" OR NEW."price_snapshot" <> OLD."price_snapshot" OR
     NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'invoice price snapshot is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "invoice_snapshot_immutable"
BEFORE UPDATE ON "invoices"
FOR EACH ROW EXECUTE FUNCTION protect_invoice_snapshot();

CREATE FUNCTION protect_price_quote_snapshot() RETURNS trigger AS $$
BEGIN
  IF NEW."order_id" <> OLD."order_id" OR NEW."order_version" <> OLD."order_version" OR
     NEW."document_analysis_id" <> OLD."document_analysis_id" OR
     NEW."pricing_configuration_version_id" <> OLD."pricing_configuration_version_id" OR
     NEW."tariff_version_id" <> OLD."tariff_version_id" OR
     NEW."inputs" <> OLD."inputs" OR NEW."breakdown" <> OLD."breakdown" OR
     NEW."subtotal_kgs" <> OLD."subtotal_kgs" OR NEW."discount_kgs" <> OLD."discount_kgs" OR
     NEW."total_kgs" <> OLD."total_kgs" OR NEW."calculated_at" <> OLD."calculated_at" OR
     NEW."offered_at" IS DISTINCT FROM OLD."offered_at" OR NEW."expires_at" <> OLD."expires_at" OR
     NEW."checksum" <> OLD."checksum" OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'price quote snapshot is immutable';
  END IF;
  IF OLD."status" IN ('ACCEPTED', 'EXPIRED', 'SUPERSEDED') AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'terminal price quote status is immutable';
  END IF;
  IF NEW."accepted_at" IS DISTINCT FROM OLD."accepted_at" AND
     NOT (OLD."status" = 'OFFERED' AND NEW."status" = 'ACCEPTED' AND OLD."accepted_at" IS NULL AND NEW."accepted_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid quote acceptance timestamp';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "price_quote_snapshot_immutable"
BEFORE UPDATE ON "price_quotes"
FOR EACH ROW EXECUTE FUNCTION protect_price_quote_snapshot();

CREATE FUNCTION protect_tariff_version() RETURNS trigger AS $$
BEGIN
  IF NEW."tariff_id" <> OLD."tariff_id" OR NEW."version" <> OLD."version" OR
     NEW."display_name" <> OLD."display_name" OR NEW."description" <> OLD."description" OR
     NEW."price_per_page_kgs" <> OLD."price_per_page_kgs" OR
     NEW."included_drawing_type" IS DISTINCT FROM OLD."included_drawing_type" OR
     NEW."included_drawing_count" <> OLD."included_drawing_count" OR
     NEW."valid_from" <> OLD."valid_from" OR NEW."created_by_user_id" <> OLD."created_by_user_id" OR
     NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'tariff version is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "tariff_version_immutable"
BEFORE UPDATE ON "tariff_versions"
FOR EACH ROW EXECUTE FUNCTION protect_tariff_version();
