-- Page count of the document laid out on the A5 media page (135 x 190 mm,
-- no Word margins). NULL for analyses made before it was measured.
ALTER TABLE "document_analyses" ADD COLUMN "a5_page_count" INTEGER;
