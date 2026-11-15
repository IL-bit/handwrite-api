import type {
  ContentCategory,
  OrderUrgency,
} from '../../generated/prisma/enums.js';

export interface ConfigureOrderInput {
  requestedDeadline?: Date;
  urgency?: OrderUrgency;
}

export interface OrderSummary {
  publicId: string;
  status: string;
  requestedDeadline: Date | null;
  urgency: string | null;
  mediaType: string | null;
  mediaTypeId: string | null;
  tariffVersionId: string | null;
  handwritingProfileId: string | null;
  fileName: string | null;
  analysisStatus: string | null;
  /** Set only while the latest analysis of the current file is FAILED. */
  analysisFailureCode: string | null;
  analysisPaperSizes: unknown;
  /** Set only for a COMPLETED analysis. */
  pageCount: number | null;
  hasA3: boolean;
  a3Accepted: boolean;
}

export interface PricingCatalogSelection {
  tariffVersionId: string;
  handwritingProfileId: string;
  mediaTypeId: string;
}

export interface ToolSelectionInput {
  analysisId: string;
  category: ContentCategory;
  toolId: string;
}
