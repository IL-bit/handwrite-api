import {
  ContentCategory,
  IncludedDrawingType,
  OrderMediaType,
  TariffCode,
  ToolType,
} from '../../generated/prisma/enums.js';
import { SYSTEM_HANDWRITING_RELEASES } from '../compiler/handwriting/system-handwriting-assets.js';
import { checksum } from '../pricing/pricing-rules.js';

export const CATALOG_BOOTSTRAP_MANIFEST = {
  release: '2026-12-17.1',
  tariffs: [
    {
      code: TariffCode.BASIC,
      displayName: 'Базовый',
      description: 'Для текстовых конспектов без включённых рисунков.',
      pricePerPageKgs: '18',
      includedDrawingType: null,
      includedDrawingCount: 0,
      drawingPricePerExtraKgs: '12',
    },
    {
      code: TariffCode.MEDICAL,
      displayName: 'Мед',
      description:
        'Для медицинских конспектов и схем. Включены первые 3 графических объекта.',
      pricePerPageKgs: '20',
      includedDrawingType: IncludedDrawingType.ANY,
      includedDrawingCount: 3,
      drawingPricePerExtraKgs: '8',
    },
    {
      code: TariffCode.DRAFTING,
      displayName: 'Чертёжник',
      description:
        'Для технических конспектов и чертежей. Включены первые 5 графических объектов.',
      pricePerPageKgs: '25',
      includedDrawingType: IncludedDrawingType.ANY,
      includedDrawingCount: 5,
      drawingPricePerExtraKgs: '7',
    },
  ],
  tools: [
    {
      code: 'BLUE_PEN',
      displayName: 'Синяя ручка',
      type: ToolType.PEN,
      color: 'Синий',
      variant: null,
      sortOrder: 0,
      chargesByCategory: Object.fromEntries(
        Object.values(ContentCategory).map((category) => [category, '0']),
      ) as Record<ContentCategory, string>,
    },
  ],
  media: [
    {
      code: 'A4_SHEETS',
      displayName: 'Листы A4',
      kind: OrderMediaType.SEPARATE_SHEETS,
      requiresMeeting: false,
      priceKgs: '0',
      metadata: { format: 'A4' },
    },
    {
      code: 'A5_SHEETS',
      displayName: 'Листы A5',
      kind: OrderMediaType.SEPARATE_SHEETS,
      requiresMeeting: false,
      priceKgs: '0',
      metadata: { format: 'A5' },
    },
    {
      code: 'NOTEBOOK_48',
      displayName: 'Тетрадь 48 листов',
      kind: OrderMediaType.SEPARATE_SHEETS,
      requiresMeeting: false,
      priceKgs: '55',
      metadata: { format: 'A5', sheets: 48, providedByService: true },
    },
    {
      code: 'NOTEBOOK_12',
      displayName: 'Тетрадь 12 листов',
      kind: OrderMediaType.SEPARATE_SHEETS,
      requiresMeeting: false,
      priceKgs: '20',
      metadata: { format: 'A5', sheets: 12, providedByService: true },
    },
    {
      code: 'CLIENT_MEDIA',
      displayName: 'Носитель клиента',
      kind: OrderMediaType.CLIENT_NOTEBOOK,
      requiresMeeting: true,
      priceKgs: '80',
      metadata: { format: 'A5', providedByClient: true },
    },
  ],
  handwritingPricing: {
    systemCoefficient: '1.0',
    customDefaultCoefficient: '1.2',
    customDefaultSetupPriceKgs: '150',
  },
  defaultQuoteValidityMinutes: 60,
  defaultRoundingPolicy: { mode: 'UP', scale: 0 } as const,
  minimumOrderKgs: '150',
  urgencyCoefficients: { STANDARD: '1' } as const,
  systemFontAssets: SYSTEM_HANDWRITING_RELEASES.map(
    ({ code, release, sourceSha256 }) => ({ code, release, sourceSha256 }),
  ),
} as const;

export const CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM = checksum(
  CATALOG_BOOTSTRAP_MANIFEST,
);
