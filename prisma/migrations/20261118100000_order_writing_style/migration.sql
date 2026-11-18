-- «Пропись»: writing style chosen for the order (print by default).
CREATE TYPE "WritingStyle" AS ENUM ('PRINT', 'CURSIVE');

ALTER TABLE "orders"
  ADD COLUMN "writing_style" "WritingStyle" NOT NULL DEFAULT 'PRINT';
