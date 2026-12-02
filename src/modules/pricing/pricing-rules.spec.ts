import { BadRequestException } from '@nestjs/common';
import { validatePricingRules } from './pricing-rules.js';

const base = {
  quoteValidityMinutes: 60,
  tariffPricesByVersion: { basic: '15' },
  drawingPricePerExtraByTariffVersion: { basic: '12' },
  roundingPolicy: { mode: 'HALF_UP', scale: 2 },
};

describe('validatePricingRules urgency by schema version', () => {
  it('keeps schema v3 Standard-only', () => {
    expect(() =>
      validatePricingRules({
        ...base,
        schemaVersion: 3,
        urgencyCoefficients: { STANDARD: '1', EXPRESS: '1.5' },
      }),
    ).toThrow(BadRequestException);
  });

  it('accepts schema v4 with an Express coefficient', () => {
    const rules = validatePricingRules({
      ...base,
      schemaVersion: 4,
      urgencyCoefficients: { STANDARD: '1', EXPRESS: '1.5' },
    });
    expect(rules.schemaVersion).toBe(4);
    expect(rules.urgencyCoefficients).toEqual({
      STANDARD: '1',
      EXPRESS: '1.5',
    });
  });

  it.each([{ STANDARD: '1' }, { STANDARD: '1', EXPRESS: '0.9' }])(
    'rejects schema v4 without a valid Express (%j)',
    (urgencyCoefficients) => {
      expect(() =>
        validatePricingRules({
          ...base,
          schemaVersion: 4,
          urgencyCoefficients,
        }),
      ).toThrow(BadRequestException);
    },
  );
});
