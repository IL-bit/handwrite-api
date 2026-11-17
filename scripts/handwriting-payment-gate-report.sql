-- Pre-migration report for 20261117120100_handwriting_payment_gate_backfill.
-- Lists custom handwriting preparations in generation states without a PAID
-- invoice carrying their HANDWRITING_SETUP line. These rows will be moved to
-- AWAITING_PAYMENT and their generated candidate/preview dropped.
-- Usage: psql "$DATABASE_URL" -f scripts/handwriting-payment-gate-report.sql
SELECT
  p.id AS preparation_id,
  p.profile_id,
  profile.name AS profile_name,
  p.owner_id,
  p.status,
  p.updated_at
FROM handwriting_preparations p
JOIN handwriting_profiles profile ON profile.id = p.profile_id
WHERE p.status IN ('PENDING', 'PROCESSING', 'NEEDS_SAMPLES', 'AWAITING_CONFIRMATION')
  AND NOT EXISTS (
    SELECT 1
    FROM orders o
    JOIN invoices i ON i.order_id = o.id AND i.status = 'PAID'
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(i.price_snapshot -> 'breakdown' -> 'lineItems') = 'array'
          THEN i.price_snapshot -> 'breakdown' -> 'lineItems'
        ELSE '[]'::jsonb
      END
    ) AS item
    WHERE o.user_id = p.owner_id
      AND item ->> 'kind' = 'HANDWRITING_SETUP'
      AND item ->> 'ruleCode' = 'handwriting-setup:' || p.profile_id
  )
ORDER BY p.updated_at;
