import { BadRequestException } from '@nestjs/common';
import { PricingService } from './pricing.service.js';
import type { PricingInput, PricingRules } from './pricing.types.js';
import { CATALOG_BOOTSTRAP_MANIFEST } from '../catalog/catalog-bootstrap.manifest.js';

const TEST_RULES: PricingRules = {
  schemaVersion: 1,
  quoteValidityMinutes: 60,
  tariffPricesByVersion: { 'tariff-v1': '10.00' },
  roundingPolicy: { mode: 'HALF_UP', scale: 2 },
};

function input(overrides: Partial<PricingInput> = {}): PricingInput {
  return {
    orderId: 'order-1',
    userId: 'user-1',
    orderVersion: 3,
    documentAnalysisId: 'analysis-1',
    documentAnalysisVersion: 1,
    pageCount: 3,
    paperSizes: [{ name: 'A4' }],
    contentCategories: ['MAIN_TEXT'],
    drawings: [],
    tariffVersionId: 'tariff-v1',
    includedDrawingCount: 0,
    handwritingProfileId: 'handwriting-1',
    isCustomHandwriting: false,
    customHandwritingSetupAlreadyPaid: false,
    toolSelections: [{ category: 'MAIN_TEXT', toolId: 'tool-1' }],
    mediaTypeId: 'media-1',
    urgency: 'STANDARD',
    requestedDeadline: '2026-11-20T10:00:00.000Z',
    capacity: {
      reservationId: 'reservation-1',
      expectedCompletion: '2026-11-20T09:00:00.000Z',
      expiresAt: '2026-11-10T11:00:00.000Z',
      estimatorVersion: 'test-v1',
      decision: 'FEASIBLE',
    },
    urgencyCoefficient: '1',
    customerFacts: { completedPaidOrderCount: 1 },
    pricingConfigurationVersionId: 'pricing-1',
    calculatedAt: '2026-11-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('PricingService', () => {
  const service = new PricingService();

  it('calculates base pages with Decimal arithmetic', () => {
    const result = service.calculate(input(), TEST_RULES);

    expect(result.subtotalKgs).toBe('30.00');
    expect(result.totalKgs).toBe('30.00');
    expect(result.lineItems[0]).toMatchObject({
      kind: 'BASE_PAGES',
      quantity: '3',
      unitPriceKgs: '10.00',
      amountAfterKgs: '30.00',
    });
  });

  it('requires an explicit rule for every billable drawing', () => {
    expect(() =>
      service.calculate(
        input({ drawings: [{ type: 'SKETCH', complexity: 'SIMPLE' }] }),
        TEST_RULES,
      ),
    ).toThrow(BadRequestException);
  });

  it('applies the approved tariff allowances and custom handwriting defaults', () => {
    const rules: PricingRules = {
      schemaVersion: 1,
      quoteValidityMinutes: 60,
      tariffPricesByVersion: {
        basic: '15',
        medical: '22',
        drafting: '28',
      },
      drawingPricesByTypeAndComplexity:
        CATALOG_BOOTSTRAP_MANIFEST.drawingPricesByTypeAndComplexity,
      handwritingCoefficients: {
        system: '1',
        CUSTOM_DEFAULT: '1.1',
        customOverride: '1.2',
      },
      customHandwritingSetupPrices: { CUSTOM_DEFAULT: '0' },
      roundingPolicy: { mode: 'HALF_UP', scale: 2 },
    };
    const calculate = (overrides: Partial<PricingInput>) =>
      service.calculate(
        input({
          pageCount: 10,
          tariffVersionId: 'basic',
          handwritingProfileId: 'system',
          ...overrides,
        }),
        rules,
      );

    expect(calculate({}).totalKgs).toBe('150.00');
    expect(
      calculate({ drawings: [{ type: 'SKETCH', complexity: 'SIMPLE' }] })
        .totalKgs,
    ).toBe('160.00');
    expect(
      calculate({
        tariffVersionId: 'medical',
        includedDrawingType: 'SKETCH',
        includedDrawingCount: 3,
        drawings: [
          { type: 'SKETCH', complexity: 'SIMPLE' },
          { type: 'SKETCH', complexity: 'MEDIUM' },
          { type: 'SKETCH', complexity: 'COMPLEX' },
        ],
      }).totalKgs,
    ).toBe('220.00');
    expect(
      calculate({
        tariffVersionId: 'medical',
        includedDrawingType: 'SKETCH',
        includedDrawingCount: 3,
        drawings: [
          { type: 'SKETCH', complexity: 'SIMPLE' },
          { type: 'SKETCH', complexity: 'SIMPLE' },
          { type: 'SKETCH', complexity: 'SIMPLE' },
          { type: 'SKETCH', complexity: 'MEDIUM' },
        ],
      }).totalKgs,
    ).toBe('235.00');
    expect(
      calculate({
        tariffVersionId: 'medical',
        includedDrawingType: 'SKETCH',
        includedDrawingCount: 3,
        drawings: [{ type: 'DRAWING', complexity: 'SIMPLE' }],
      }).totalKgs,
    ).toBe('230.00');
    expect(
      calculate({
        tariffVersionId: 'drafting',
        includedDrawingType: 'DRAWING',
        includedDrawingCount: 5,
        drawings: Array.from({ length: 6 }, (_, index) => ({
          type: 'DRAWING' as const,
          complexity: index === 5 ? ('COMPLEX' as const) : ('SIMPLE' as const),
        })),
      }).totalKgs,
    ).toBe('302.00');
    expect(
      calculate({
        handwritingProfileId: 'custom',
        isCustomHandwriting: true,
      }).totalKgs,
    ).toBe('165.00');
    expect(
      calculate({
        handwritingProfileId: 'customOverride',
        isCustomHandwriting: true,
      }).totalKgs,
    ).toBe('180.00');
  });

  it('charges only detected tool categories', () => {
    const rules: PricingRules = {
      ...TEST_RULES,
      toolChargesByToolAndCategory: {
        'tool-1:MAIN_TEXT': '2.00',
        'tool-2:HEADINGS': '99.00',
      },
    };
    const result = service.calculate(input(), rules);

    expect(result.totalKgs).toBe('32.00');
    expect(
      result.lineItems.filter((item) => item.kind === 'TOOL'),
    ).toHaveLength(1);
  });

  it('applies drawing allowance, handwriting, media and setup in order', () => {
    const rules: PricingRules = {
      ...TEST_RULES,
      drawingPricesByTypeAndComplexity: {
        'SKETCH:SIMPLE': '5.00',
        'SKETCH:MEDIUM': '8.00',
      },
      handwritingCoefficients: { 'handwriting-1': '1.5' },
      customHandwritingSetupPrices: { 'handwriting-1': '20.00' },
      mediaPrices: { 'media-1': '7.00' },
    };
    const result = service.calculate(
      input({
        drawings: [
          { type: 'SKETCH', complexity: 'SIMPLE' },
          { type: 'SKETCH', complexity: 'MEDIUM' },
        ],
        includedDrawingType: 'SKETCH',
        includedDrawingCount: 1,
        isCustomHandwriting: true,
      }),
      rules,
    );

    expect(result.subtotalKgs).toBe('84.00');
    expect(result.totalKgs).toBe('84.00');
  });

  it('applies non-overlapping volume and first-order discounts before minimum', () => {
    const rules: PricingRules = {
      ...TEST_RULES,
      volumeDiscounts: [{ minPages: 3, maxPages: 5, percent: '10' }],
      firstOrderDiscount: { percent: '20' },
      minimumOrderKgs: '25',
    };
    const result = service.calculate(
      input({ customerFacts: { completedPaidOrderCount: 0 } }),
      rules,
    );

    expect(result.subtotalKgs).toBe('30.00');
    expect(result.discountKgs).toBe('8.40');
    expect(result.totalKgs).toBe('25.00');
    expect(result.lineItems.at(-1)?.kind).toBe('MINIMUM_ORDER_ADJUSTMENT');
  });

  it('uses the published rounding policy and never returns a negative total', () => {
    const result = service.calculate(
      input({
        pageCount: 1,
        customerFacts: { completedPaidOrderCount: 0 },
      }),
      {
        ...TEST_RULES,
        tariffPricesByVersion: { 'tariff-v1': '0.01' },
        handwritingCoefficients: { 'handwriting-1': '1.5' },
        firstOrderDiscount: { percent: '100' },
        roundingPolicy: { mode: 'UP', scale: 0 },
      },
    );

    expect(result.totalKgs).toBe('0.00');
  });

  it('is deterministic for the same immutable input and rules', () => {
    const first = service.calculate(input(), TEST_RULES);
    const second = service.calculate(input(), structuredClone(TEST_RULES));

    expect(second).toEqual(first);
  });

  it('keeps the signed line-item sum equal to total', () => {
    const result = service.calculate(
      input({ customerFacts: { completedPaidOrderCount: 0 } }),
      {
        ...TEST_RULES,
        mediaPrices: { 'media-1': '5' },
        firstOrderDiscount: { percent: '25' },
        minimumOrderKgs: '20',
      },
    );
    const sum = result.lineItems.reduce(
      (total, item) => total + Number(item.amountAfterKgs),
      0,
    );

    expect(sum.toFixed(2)).toBe(result.totalKgs);
  });

  it('does not mutate a published rules snapshot', () => {
    const rules = structuredClone(TEST_RULES);
    const before = JSON.stringify(rules);

    service.calculate(input(), rules);

    expect(JSON.stringify(rules)).toBe(before);
  });

  it('keeps base amount monotonic as page count grows', () => {
    let previous = 0;
    for (let pages = 1; pages <= 100; pages += 1) {
      const result = service.calculate(input({ pageCount: pages }), TEST_RULES);
      const base = result.lineItems.find((item) => item.kind === 'BASE_PAGES');
      expect(base).toBeDefined();
      const amount = Number(base?.amountAfterKgs);
      expect(amount).toBeGreaterThanOrEqual(previous);
      previous = amount;
    }
  });

  it('rejects unknown rule fields and overlapping discount ranges', () => {
    expect(() =>
      service.calculate(input(), { ...TEST_RULES, executable: 'code' }),
    ).toThrow('unknown field');
    expect(() =>
      service.calculate(input(), {
        ...TEST_RULES,
        volumeDiscounts: [
          { minPages: 1, maxPages: 10, percent: '5' },
          { minPages: 10, percent: '10' },
        ],
      }),
    ).toThrow('overlap');
  });

  it('prices express as a separate urgency line', () => {
    const result = service.calculate(
      input({ urgency: 'EXPRESS', urgencyCoefficient: '1.5' }),
      {
        ...TEST_RULES,
        schemaVersion: 2,
        urgencyCoefficients: { STANDARD: '1', EXPRESS: '1.5' },
      },
    );

    expect(result.lineItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'URGENCY', quantity: '1.5' }),
      ]),
    );
  });
});
