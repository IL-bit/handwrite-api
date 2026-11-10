import type {
  ContentCategory,
  OrderMediaType,
  OrderUrgency,
} from '../../generated/prisma/enums.js';

export interface ConfigureOrderInput {
  requestedDeadline?: Date;
  urgency?: OrderUrgency;
  mediaType?: OrderMediaType;
}

export interface OrderSummary {
  publicId: string;
  status: string;
  requestedDeadline: Date | null;
  urgency: string | null;
  mediaType: string | null;
  fileName: string | null;
  analysisStatus: string | null;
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
