import {
  IncludedDrawingType,
  TariffCode,
} from '../../generated/prisma/enums.js';
import { SYSTEM_HANDWRITING_RELEASES } from '../compiler/handwriting/system-handwriting-assets.js';
import { checksum } from '../pricing/pricing-rules.js';

export const CATALOG_BOOTSTRAP_MANIFEST = {
  release: '2026-11-13.1',
  tariffs: [
    {
      code: TariffCode.BASIC,
      displayName: 'Базовый',
      description: 'Для текстовых конспектов без включённых рисунков.',
      pricePerPageKgs: '15',
      includedDrawingType: null,
      includedDrawingCount: 0,
    },
    {
      code: TariffCode.MEDICAL,
      displayName: 'Медицинский',
      description: 'Для медицинских конспектов и схем. Включено до 3 эскизов.',
      pricePerPageKgs: '22',
      includedDrawingType: IncludedDrawingType.SKETCH,
      includedDrawingCount: 3,
    },
    {
      code: TariffCode.DRAFTING,
      displayName: 'Чертёжный',
      description:
        'Для технических конспектов и чертежей. Включено до 5 чертежей.',
      pricePerPageKgs: '28',
      includedDrawingType: IncludedDrawingType.DRAWING,
      includedDrawingCount: 5,
    },
  ],
  drawingPricesByTypeAndComplexity: {
    'SKETCH:SIMPLE': '10',
    'SKETCH:MEDIUM': '15',
    'SKETCH:COMPLEX': '22',
    'DRAWING:SIMPLE': '10',
    'DRAWING:MEDIUM': '15',
    'DRAWING:COMPLEX': '22',
  },
  handwritingPricing: {
    systemCoefficient: '1',
    customDefaultCoefficient: '1.1',
    customDefaultSetupPriceKgs: '0',
  },
  defaultQuoteValidityMinutes: 60,
  defaultRoundingPolicy: { mode: 'HALF_UP', scale: 2 } as const,
  systemFontAssets: SYSTEM_HANDWRITING_RELEASES.map(
    ({ code, release, sourceSha256 }) => ({ code, release, sourceSha256 }),
  ),
} as const;

export const CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM = checksum(
  CATALOG_BOOTSTRAP_MANIFEST,
);
