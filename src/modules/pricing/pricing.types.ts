export const PRICING_SCHEMA_VERSION = 3 as const;
/**
 * Same structure as schemaVersion 3 plus a published EXPRESS coefficient.
 * v3 stays Standard-only; setting Express moves a draft to this version.
 */
export const PRICING_EXPRESS_SCHEMA_VERSION = 4 as const;

/** Versions priced per tariff (drawing price per extra, Standard=1). */
export function isTariffPricingSchema(
  schemaVersion: unknown,
): schemaVersion is
  typeof PRICING_SCHEMA_VERSION | typeof PRICING_EXPRESS_SCHEMA_VERSION {
  return (
    schemaVersion === PRICING_SCHEMA_VERSION ||
    schemaVersion === PRICING_EXPRESS_SCHEMA_VERSION
  );
}

export type MoneyString = string;
export type RoundingMode = 'HALF_UP' | 'UP';

export interface VolumeDiscountRule {
  minPages: number;
  maxPages?: number;
  percent: MoneyString;
}

export interface PricingRules {
  schemaVersion:
    | 1
    | 2
    | typeof PRICING_SCHEMA_VERSION
    | typeof PRICING_EXPRESS_SCHEMA_VERSION;
  quoteValidityMinutes: number;
  tariffPricesByVersion: Record<string, MoneyString>;
  drawingPricesByTypeAndComplexity?: Record<string, MoneyString>;
  drawingPricePerExtraByTariffVersion?: Record<string, MoneyString>;
  toolChargesByToolAndCategory?: Record<string, MoneyString>;
  mediaPrices?: Record<string, MoneyString>;
  handwritingCoefficients?: Record<string, MoneyString>;
  customHandwritingSetupPrices?: Record<string, MoneyString>;
  urgencyCoefficients?: Partial<Record<'STANDARD' | 'EXPRESS', MoneyString>> & {
    STANDARD: MoneyString;
  };
  volumeDiscounts?: VolumeDiscountRule[];
  firstOrderDiscount?: { percent: MoneyString };
  minimumOrderKgs?: MoneyString;
  roundingPolicy: { mode: RoundingMode; scale: 0 | 2 };
}

export interface PricingDrawing {
  type: 'SKETCH' | 'DRAWING';
  complexity: 'SIMPLE' | 'MEDIUM' | 'COMPLEX';
}

export interface PricingToolSelection {
  category: string;
  toolId: string;
  toolDisplayName?: string;
}

export interface PricingInput {
  orderId: string;
  userId: string;
  orderVersion: number;
  documentAnalysisId: string;
  documentAnalysisVersion: number;
  pageCount: number;
  paperSizes: unknown;
  contentCategories: string[];
  drawings: PricingDrawing[];
  tariffVersionId: string;
  tariffDisplayName?: string;
  includedDrawingType?: PricingDrawing['type'] | 'ANY';
  includedDrawingCount: number;
  handwritingProfileId: string;
  handwritingProfileName?: string;
  isCustomHandwriting: boolean;
  /**
   * Coefficient measured from the client's own handwriting asset. Used when
   * the owner set no coefficient for this profile; absent until the
   * handwriting is ready, so the custom default applies.
   */
  measuredHandwritingCoefficient?: MoneyString;
  customHandwritingSetupAlreadyPaid: boolean;
  toolSelections: PricingToolSelection[];
  mediaTypeId: string;
  mediaDisplayName?: string;
  urgency: 'STANDARD' | 'EXPRESS';
  requestedDeadline: string | null;
  capacity: {
    reservationId: string;
    expectedCompletion: string;
    expiresAt: string;
    estimatorVersion: string;
    decision: 'FEASIBLE';
  };
  urgencyCoefficient: MoneyString;
  customerFacts: { completedPaidOrderCount: number };
  pricingConfigurationVersionId: string;
  calculatedAt: string;
}

export type PriceLineItemKind =
  | 'BASE_PAGES'
  | 'DRAWING'
  | 'TOOL'
  | 'HANDWRITING_COEFFICIENT'
  | 'HANDWRITING_SETUP'
  | 'MEDIA'
  | 'URGENCY'
  | 'VOLUME_DISCOUNT'
  | 'FIRST_ORDER_DISCOUNT'
  | 'MINIMUM_ORDER_ADJUSTMENT'
  | 'ROUNDING_ADJUSTMENT';

export interface PriceLineItem {
  kind: PriceLineItemKind;
  ruleCode: string;
  quantity: string;
  unitPriceKgs: MoneyString;
  amountBeforeKgs: MoneyString;
  amountAfterKgs: MoneyString;
  explanation: string;
}

export interface PricingResult {
  currency: 'KGS';
  subtotalKgs: MoneyString;
  discountKgs: MoneyString;
  totalKgs: MoneyString;
  lineItems: PriceLineItem[];
  checksum: string;
}
