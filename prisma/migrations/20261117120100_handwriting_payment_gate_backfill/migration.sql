-- Backfill for the handwriting payment gate.
-- Run scripts/handwriting-payment-gate-report.sql BEFORE applying: it lists the
-- unpaid preparations that this migration moves back to AWAITING_PAYMENT.

-- 1. paidAt / paidInvoiceId from the earliest PAID invoice of the profile owner
--    that contains the HANDWRITING_SETUP line for this profile.
WITH paid_setup AS (
  SELECT DISTINCT ON (p.id)
    p.id AS preparation_id,
    i.id AS invoice_id,
    COALESCE(i.paid_at, i.updated_at) AS paid_at
  FROM "handwriting_preparations" p
  JOIN "orders" o ON o.user_id = p.owner_id
  JOIN "invoices" i ON i.order_id = o.id AND i.status = 'PAID'
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(i.price_snapshot -> 'breakdown' -> 'lineItems') = 'array'
        THEN i.price_snapshot -> 'breakdown' -> 'lineItems'
      ELSE '[]'::jsonb
    END
  ) AS item
  WHERE item ->> 'kind' = 'HANDWRITING_SETUP'
    AND item ->> 'ruleCode' = 'handwriting-setup:' || p.profile_id
  ORDER BY p.id, COALESCE(i.paid_at, i.updated_at) ASC, i.created_at ASC
)
UPDATE "handwriting_preparations" p
SET "paid_at" = ps.paid_at,
    "paid_invoice_id" = ps.invoice_id
FROM paid_setup ps
WHERE p.id = ps.preparation_id
  AND p.paid_at IS NULL;

-- 2. Every preparation that already has a client PDF has received the template.
UPDATE "handwriting_preparations" p
SET "template_sent_at" = first_pdf.created_at
FROM (
  SELECT preparation_id, MIN(created_at) AS created_at
  FROM "handwriting_source_files"
  WHERE kind = 'CLIENT_PDF'
  GROUP BY preparation_id
) first_pdf
WHERE p.id = first_pdf.preparation_id
  AND p.template_sent_at IS NULL;

-- 3. Unpaid generation (PENDING / PROCESSING / AWAITING_CONFIRMATION) goes back
--    to AWAITING_PAYMENT with the latest client PDF as the job input. The
--    generated candidate and preview are dropped (storage objects are removed
--    by `npm run storage:reconcile`). NEEDS_SAMPLES stays as is: it is a valid
--    pre-payment state and has no readable PDF to charge for.
UPDATE "handwriting_preparations" p
SET "status" = 'AWAITING_PAYMENT',
    "storage_key" = latest_pdf.storage_key,
    "attempts" = 0,
    "locked_at" = NULL,
    "error_code" = NULL,
    "preview" = NULL,
    "missing_glyphs" = '[]'::jsonb,
    "available_at" = CURRENT_TIMESTAMP
FROM (
  SELECT DISTINCT ON (preparation_id) preparation_id, storage_key
  FROM "handwriting_source_files"
  WHERE kind = 'CLIENT_PDF' AND deleted_at IS NULL
  ORDER BY preparation_id, version DESC
) latest_pdf
WHERE p.id = latest_pdf.preparation_id
  AND p.paid_at IS NULL
  AND p.status IN ('PENDING', 'PROCESSING', 'AWAITING_CONFIRMATION');

UPDATE "handwriting_profiles" profile
SET "preview_storage_key" = NULL
FROM "handwriting_preparations" p
WHERE p.profile_id = profile.id
  AND p.status = 'AWAITING_PAYMENT'
  AND profile.preview_storage_key IS NOT NULL;
