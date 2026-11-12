ALTER TABLE "handwriting_profiles"
ADD COLUMN "system_code" VARCHAR(32);

CREATE UNIQUE INDEX "handwriting_profiles_system_code_key"
ON "handwriting_profiles"("system_code");

ALTER TABLE "handwriting_profiles"
ADD CONSTRAINT "handwriting_profiles_system_code_check"
CHECK (
  "system_code" IS NULL
  OR (
    "type" = 'PRESET'
    AND "owner_id" IS NULL
    AND "system_code" IN ('INTER', 'MONTSERRAT')
  )
);

INSERT INTO "handwriting_profiles" (
  "id",
  "owner_id",
  "type",
  "system_code",
  "name",
  "status",
  "format_version",
  "created_at",
  "updated_at"
)
VALUES
  (
    'system-handwriting-inter',
    NULL,
    'PRESET',
    'INTER',
    'Inter',
    'ACTIVE',
    1,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    'system-handwriting-montserrat',
    NULL,
    'PRESET',
    'MONTSERRAT',
    'Montserrat',
    'ACTIVE',
    1,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  )
ON CONFLICT ("system_code") DO NOTHING;
