-- Compiler configuration v2: text size from the DOCX.
-- 8 pt = half a line (5 mm), 14 pt = one line (10 mm, two notebook cells),
-- linear in between, proportional above 14 pt. v1 (fixed 5 mm em) is
-- retired; compilations created with v1 keep their snapshot.

UPDATE "compiler_configuration_versions"
SET "status" = 'RETIRED'
WHERE "status" = 'ACTIVE';

INSERT INTO "compiler_configuration_versions" (
  "id", "version", "schema_version", "status", "configuration", "checksum"
) VALUES (
  'compiler-config-v2',
  2,
  1,
  'ACTIVE',
  '{"schemaVersion":1,"numericPrecision":4,"supportedPaperSizes":[{"name":"A4","width":210,"height":297},{"name":"A3","width":297,"height":420}],"layout":{"lineHeightMm":7,"paragraphSpacingMm":3,"headingSpacingMm":4,"wordSpacingMm":2.4},"optimizer":{"operationBudget":100000,"joinToleranceMm":0.01},"simulation":{"drawSpeedMmPerSecond":20,"travelSpeedMmPerSecond":50,"penLiftSeconds":0.2,"toolChangeSeconds":15,"pageHandlingSeconds":10},"preview":{"maxElements":250000,"maxPoints":1000000,"maxBytes":10000000},"typography":{"referenceFontSizePt":14,"referenceLineHeightMm":10,"referenceGlyphEmMm":7,"minFontSizePt":8,"minLineHeightMm":5,"maxFontSizePt":72,"defaultFontSizePt":14}}'::jsonb,
  '9a7d1065c9337f83354e4e69c590d5822b573756da92a50e7876a0a7edebe677'
)
ON CONFLICT ("id") DO NOTHING;
