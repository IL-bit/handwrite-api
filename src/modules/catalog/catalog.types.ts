import type {
  IncludedDrawingType,
  TariffCode,
  ToolType,
  OrderMediaType,
} from '../../generated/prisma/enums.js';

export interface CreateTariffVersionInput {
  code: TariffCode;
  displayName: string;
  description: string;
  pricePerPageKgs: string;
  includedDrawingType?: IncludedDrawingType;
  includedDrawingCount: number;
  validFrom: Date;
}

export interface CreateToolInput {
  code: string;
  displayName: string;
  type: ToolType;
  color: string;
  variant?: string;
  sortOrder?: number;
  operationId?: string;
}

export interface CreateMediaTypeInput {
  code: string;
  displayName: string;
  requiresMeeting: boolean;
  kind: OrderMediaType;
  metadata?: Record<string, string | number | boolean>;
  operationId?: string;
}
