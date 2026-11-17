/**
 * The custom handwriting setup is charged as a HANDWRITING_SETUP line in the
 * invoice price snapshot (`breakdown.lineItems`) with
 * `ruleCode = handwriting-setup:<profileId>`. A confirmed invoice carrying
 * that line is the "payment key" that unlocks SFF generation.
 */
export const HANDWRITING_SETUP_RULE_PREFIX = 'handwriting-setup:';
export const HANDWRITING_SETUP_PAID_EVENT = 'handwriting.setup-paid.v1';

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function handwritingSetupProfileIds(priceSnapshot: unknown): string[] {
  const breakdown = record(record(priceSnapshot)?.breakdown);
  const lineItems = Array.isArray(breakdown?.lineItems)
    ? breakdown.lineItems
    : [];
  const profileIds = new Set<string>();
  for (const value of lineItems) {
    const item = record(value);
    if (
      item?.kind === 'HANDWRITING_SETUP' &&
      typeof item.ruleCode === 'string' &&
      item.ruleCode.startsWith(HANDWRITING_SETUP_RULE_PREFIX) &&
      item.ruleCode.length > HANDWRITING_SETUP_RULE_PREFIX.length
    ) {
      profileIds.add(item.ruleCode.slice(HANDWRITING_SETUP_RULE_PREFIX.length));
    }
  }
  return [...profileIds];
}
