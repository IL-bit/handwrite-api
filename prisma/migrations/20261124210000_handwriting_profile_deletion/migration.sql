-- The client deletes their own handwriting: it disappears for them, while
-- finished orders and compilations keep referring to the row.
ALTER TABLE "handwriting_profiles" ADD COLUMN "deleted_at" TIMESTAMP(3);
