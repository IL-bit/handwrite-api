import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import {
  isTariffPricingSchema,
  PRICING_EXPRESS_SCHEMA_VERSION,
  PRICING_SCHEMA_VERSION,
  type PricingRules,
  type VolumeDiscountRule,
} from './pricing.types.js';

const ROOT_KEYS = new Set([
  'schemaVersion',
  'quoteValidityMinutes',
  'tariffPricesByVersion',
  'drawingPricesByTypeAndComplexity',
  'drawingPricePerExtraByTariffVersion',
  'toolChargesByToolAndCategory',
  'mediaPrices',
  'handwritingCoefficients',
  'customHandwritingSetupPrices',
  'urgencyCoefficients',
  'volumeDiscounts',
  'firstOrderDiscount',
  'minimumOrderKgs',
  'roundingPolicy',
]);

const MONEY_PATTERN = /^(0|[1-9]\d{0,15})(\.\d{1,2})?$/u;
const COEFFICIENT_PATTERN = /^(0|[1-9]\d{0,7})(\.\d{1,4})?$/u;

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  name: string,
): void {
  const unknown = Object.keys(value).find((key) => !allowed.has(key));
  if (unknown !== undefined) {
    throw new BadRequestException(`${name} contains unknown field ${unknown}`);
  }
}

function decimalString(
  value: unknown,
  name: string,
  pattern = MONEY_PATTERN,
): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new BadRequestException(
      `${name} must be a non-negative decimal string`,
    );
  }
  return new Prisma.Decimal(value).toString();
}

function decimalMap(
  value: unknown,
  name: string,
  pattern = MONEY_PATTERN,
): Record<string, string> {
  const source = record(value, name);
  if (Object.keys(source).length > 1_000) {
    throw new BadRequestException(`${name} contains too many entries`);
  }
  const result: Record<string, string> = {};
  for (const [key, amount] of Object.entries(source)) {
    if (key.length === 0 || key.length > 256) {
      throw new BadRequestException(`${name} contains an invalid key`);
    }
    result[key] = decimalString(amount, `${name}.${key}`, pattern);
  }
  return result;
}

function volumeDiscounts(value: unknown): VolumeDiscountRule[] {
  if (!Array.isArray(value) || value.length > 100) {
    throw new BadRequestException('volumeDiscounts must be an array');
  }
  const result = value.map((item, index) => {
    const source = record(item, `volumeDiscounts[${index}]`);
    assertExactKeys(
      source,
      new Set(['minPages', 'maxPages', 'percent']),
      `volumeDiscounts[${index}]`,
    );
    if (!Number.isSafeInteger(source.minPages) || Number(source.minPages) < 1) {
      throw new BadRequestException('volume minPages must be positive');
    }
    if (
      source.maxPages !== undefined &&
      (!Number.isSafeInteger(source.maxPages) ||
        Number(source.maxPages) < Number(source.minPages))
    ) {
      throw new BadRequestException('volume maxPages is invalid');
    }
    const percent = decimalString(source.percent, 'volume percent');
    if (new Prisma.Decimal(percent).greaterThan(100)) {
      throw new BadRequestException('discount percent cannot exceed 100');
    }
    return {
      minPages: Number(source.minPages),
      ...(source.maxPages === undefined
        ? {}
        : { maxPages: Number(source.maxPages) }),
      percent,
    };
  });
  const sorted = [...result].sort((a, b) => a.minPages - b.minPages);
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1];
    const current = sorted[index];
    if (
      previous !== undefined &&
      current !== undefined &&
      (previous.maxPages === undefined || previous.maxPages >= current.minPages)
    ) {
      throw new BadRequestException('volume discount ranges overlap');
    }
  }
  return sorted;
}

export function validatePricingRules(value: unknown): PricingRules {
  const serialized = canonicalJson(value);
  if (serialized.length > 65_536) {
    throw new BadRequestException('pricing rules are too large');
  }
  const source = record(value, 'rules');
  assertExactKeys(source, ROOT_KEYS, 'rules');
  if (
    source.schemaVersion !== 1 &&
    source.schemaVersion !== 2 &&
    !isTariffPricingSchema(source.schemaVersion)
  ) {
    throw new BadRequestException('unsupported pricing schemaVersion');
  }
  if (
    !Number.isSafeInteger(source.quoteValidityMinutes) ||
    Number(source.quoteValidityMinutes) < 1 ||
    Number(source.quoteValidityMinutes) > 43_200
  ) {
    throw new BadRequestException('quoteValidityMinutes is invalid');
  }
  const rounding = record(source.roundingPolicy, 'roundingPolicy');
  assertExactKeys(rounding, new Set(['mode', 'scale']), 'roundingPolicy');
  if (rounding.mode !== 'HALF_UP' && rounding.mode !== 'UP') {
    throw new BadRequestException('rounding mode is invalid');
  }
  if (rounding.scale !== 0 && rounding.scale !== 2) {
    throw new BadRequestException('rounding scale is invalid');
  }

  const rules: PricingRules = {
    schemaVersion: source.schemaVersion,
    quoteValidityMinutes: Number(source.quoteValidityMinutes),
    tariffPricesByVersion: decimalMap(
      source.tariffPricesByVersion,
      'tariffPricesByVersion',
    ),
    roundingPolicy: { mode: rounding.mode, scale: rounding.scale },
  };
  if (Object.keys(rules.tariffPricesByVersion).length === 0) {
    throw new BadRequestException('at least one tariff price is required');
  }
  if (source.drawingPricesByTypeAndComplexity !== undefined) {
    if (isTariffPricingSchema(source.schemaVersion)) {
      throw new BadRequestException(
        `drawingPricesByTypeAndComplexity is not supported by schemaVersion ${String(source.schemaVersion)}`,
      );
    }
    rules.drawingPricesByTypeAndComplexity = decimalMap(
      source.drawingPricesByTypeAndComplexity,
      'drawingPricesByTypeAndComplexity',
    );
  }
  if (source.drawingPricePerExtraByTariffVersion !== undefined) {
    if (!isTariffPricingSchema(source.schemaVersion)) {
      throw new BadRequestException(
        'drawingPricePerExtraByTariffVersion requires schemaVersion 3 or 4',
      );
    }
    rules.drawingPricePerExtraByTariffVersion = decimalMap(
      source.drawingPricePerExtraByTariffVersion,
      'drawingPricePerExtraByTariffVersion',
    );
  }
  if (isTariffPricingSchema(source.schemaVersion)) {
    const tariffIds = Object.keys(rules.tariffPricesByVersion).sort();
    const drawingTariffIds = Object.keys(
      rules.drawingPricePerExtraByTariffVersion ?? {},
    ).sort();
    if (
      tariffIds.length !== drawingTariffIds.length ||
      tariffIds.some((id, index) => id !== drawingTariffIds[index])
    ) {
      throw new BadRequestException(
        'drawing tariff pricing mapping must exactly match tariff versions',
      );
    }
  }
  if (source.toolChargesByToolAndCategory !== undefined) {
    rules.toolChargesByToolAndCategory = decimalMap(
      source.toolChargesByToolAndCategory,
      'toolChargesByToolAndCategory',
    );
  }
  if (source.mediaPrices !== undefined) {
    rules.mediaPrices = decimalMap(source.mediaPrices, 'mediaPrices');
  }
  if (source.handwritingCoefficients !== undefined) {
    rules.handwritingCoefficients = decimalMap(
      source.handwritingCoefficients,
      'handwritingCoefficients',
      COEFFICIENT_PATTERN,
    );
    if (
      Object.values(rules.handwritingCoefficients).some((coefficient) =>
        new Prisma.Decimal(coefficient).lessThan(1),
      )
    ) {
      throw new BadRequestException(
        'handwriting coefficient must be at least 1',
      );
    }
  }
  if (source.customHandwritingSetupPrices !== undefined) {
    rules.customHandwritingSetupPrices = decimalMap(
      source.customHandwritingSetupPrices,
      'customHandwritingSetupPrices',
    );
  }
  if (source.urgencyCoefficients !== undefined) {
    const coefficients = decimalMap(
      source.urgencyCoefficients,
      'urgencyCoefficients',
      COEFFICIENT_PATTERN,
    );
    if (
      Object.keys(coefficients).some(
        (key) => key !== 'STANDARD' && key !== 'EXPRESS',
      ) ||
      coefficients.STANDARD === undefined ||
      !new Prisma.Decimal(coefficients.STANDARD).equals(1) ||
      ((source.schemaVersion === 2 ||
        source.schemaVersion === PRICING_EXPRESS_SCHEMA_VERSION) &&
        (coefficients.EXPRESS === undefined ||
          new Prisma.Decimal(coefficients.EXPRESS).lessThan(1))) ||
      (source.schemaVersion === PRICING_SCHEMA_VERSION &&
        coefficients.EXPRESS !== undefined)
    ) {
      throw new BadRequestException(
        source.schemaVersion === PRICING_SCHEMA_VERSION
          ? 'schemaVersion 3 supports STANDARD urgency only; use schemaVersion 4 for EXPRESS'
          : 'urgency coefficients require STANDARD=1 and EXPRESS>=1',
      );
    }
    rules.urgencyCoefficients = {
      STANDARD: coefficients.STANDARD,
      ...(coefficients.EXPRESS === undefined
        ? {}
        : { EXPRESS: coefficients.EXPRESS }),
    };
  } else if (
    source.schemaVersion === 2 ||
    isTariffPricingSchema(source.schemaVersion)
  ) {
    throw new BadRequestException('urgencyCoefficients are required');
  }
  if (source.volumeDiscounts !== undefined) {
    rules.volumeDiscounts = volumeDiscounts(source.volumeDiscounts);
  }
  if (source.firstOrderDiscount !== undefined) {
    const discount = record(source.firstOrderDiscount, 'firstOrderDiscount');
    assertExactKeys(discount, new Set(['percent']), 'firstOrderDiscount');
    const percent = decimalString(
      discount.percent,
      'firstOrderDiscount.percent',
    );
    if (new Prisma.Decimal(percent).greaterThan(100)) {
      throw new BadRequestException('discount percent cannot exceed 100');
    }
    rules.firstOrderDiscount = { percent };
  }
  if (source.minimumOrderKgs !== undefined) {
    rules.minimumOrderKgs = decimalString(
      source.minimumOrderKgs,
      'minimumOrderKgs',
    );
  }
  return rules;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([left], [right]) => left.localeCompare(right),
  );
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}

export function checksum(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
