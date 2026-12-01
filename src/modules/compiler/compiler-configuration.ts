import { createHash } from 'node:crypto';
import type {
  CompilerConfiguration,
  CompilerTypography,
} from './compilation.types.js';

export const COMPILER_VERSION = 'compiler-prototype-v1';
export const PARSER_VERSION = 'docx-normalizer-v3';

/** 8 pt = half a line (5 mm), 14 pt = one line (10 mm) — owner's decision. */
export const DEFAULT_TYPOGRAPHY: CompilerTypography = {
  referenceFontSizePt: 14,
  referenceLineHeightMm: 10,
  referenceGlyphEmMm: 7,
  minFontSizePt: 8,
  minLineHeightMm: 5,
  maxFontSizePt: 72,
  defaultFontSizePt: 14,
};

export const DEFAULT_COMPILER_CONFIGURATION: CompilerConfiguration = {
  schemaVersion: 1,
  numericPrecision: 4,
  supportedPaperSizes: [
    { name: 'A4', width: 210, height: 297 },
    { name: 'A3', width: 297, height: 420 },
  ],
  layout: {
    lineHeightMm: 7,
    paragraphSpacingMm: 3,
    headingSpacingMm: 4,
    wordSpacingMm: 2.4,
  },
  optimizer: { operationBudget: 100_000, joinToleranceMm: 0.01 },
  simulation: {
    drawSpeedMmPerSecond: 20,
    travelSpeedMmPerSecond: 50,
    penLiftSeconds: 0.2,
    toolChangeSeconds: 15,
    pageHandlingSeconds: 10,
  },
  preview: { maxElements: 250_000, maxPoints: 1_000_000, maxBytes: 10_000_000 },
  typography: DEFAULT_TYPOGRAPHY,
};

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, sortValue(child)]),
  );
}

export function stableJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function configurationChecksum(
  configuration: CompilerConfiguration,
): string {
  return sha256(stableJson(configuration));
}

export function parseCompilerConfiguration(
  value: unknown,
): CompilerConfiguration {
  if (typeof value !== 'object' || value === null) {
    throw new Error('INVALID_COMPILER_CONFIGURATION');
  }
  const configuration = value as Partial<CompilerConfiguration>;
  const exactKeys = (candidate: object, expected: string[]) =>
    Object.keys(candidate).sort().join('|') === [...expected].sort().join('|');
  if (
    !exactKeys(value, [
      'schemaVersion',
      'numericPrecision',
      'supportedPaperSizes',
      'layout',
      'optimizer',
      'simulation',
      'preview',
      ...('typography' in value ? ['typography'] : []),
    ]) ||
    configuration.schemaVersion !== 1 ||
    !Number.isInteger(configuration.numericPrecision) ||
    (configuration.numericPrecision ?? -1) < 0 ||
    (configuration.numericPrecision ?? 99) > 8 ||
    !Array.isArray(configuration.supportedPaperSizes) ||
    typeof configuration.layout !== 'object' ||
    configuration.layout === null ||
    typeof configuration.optimizer !== 'object' ||
    configuration.optimizer === null ||
    typeof configuration.simulation !== 'object' ||
    configuration.simulation === null ||
    typeof configuration.preview !== 'object' ||
    configuration.preview === null
  ) {
    throw new Error('INVALID_COMPILER_CONFIGURATION');
  }
  if (
    !exactKeys(configuration.layout, [
      'lineHeightMm',
      'paragraphSpacingMm',
      'headingSpacingMm',
      'wordSpacingMm',
    ]) ||
    !exactKeys(configuration.optimizer, [
      'operationBudget',
      'joinToleranceMm',
    ]) ||
    !exactKeys(configuration.simulation, [
      'drawSpeedMmPerSecond',
      'travelSpeedMmPerSecond',
      'penLiftSeconds',
      'toolChangeSeconds',
      'pageHandlingSeconds',
    ]) ||
    !exactKeys(configuration.preview, ['maxElements', 'maxPoints', 'maxBytes'])
  ) {
    throw new Error('INVALID_COMPILER_CONFIGURATION');
  }
  const positive = [
    configuration.layout.lineHeightMm,
    configuration.layout.paragraphSpacingMm,
    configuration.layout.headingSpacingMm,
    configuration.layout.wordSpacingMm,
    configuration.optimizer.operationBudget,
    configuration.optimizer.joinToleranceMm,
    configuration.simulation.drawSpeedMmPerSecond,
    configuration.simulation.travelSpeedMmPerSecond,
    configuration.simulation.penLiftSeconds,
    configuration.simulation.toolChangeSeconds,
    configuration.simulation.pageHandlingSeconds,
    configuration.preview.maxElements,
    configuration.preview.maxPoints,
    configuration.preview.maxBytes,
  ];
  if (positive.some((item) => !Number.isFinite(item) || item <= 0)) {
    throw new Error('INVALID_COMPILER_CONFIGURATION');
  }
  for (const paper of configuration.supportedPaperSizes) {
    if (
      !exactKeys(paper, ['name', 'width', 'height']) ||
      (paper.name !== 'A4' && paper.name !== 'A3') ||
      !Number.isFinite(paper.width) ||
      !Number.isFinite(paper.height) ||
      paper.width <= 0 ||
      paper.height <= 0
    ) {
      throw new Error('INVALID_COMPILER_CONFIGURATION');
    }
  }
  if (configuration.typography !== undefined) {
    parseTypography(configuration.typography, exactKeys);
  }
  return configuration as CompilerConfiguration;
}

const TYPOGRAPHY_KEYS = [
  'referenceFontSizePt',
  'referenceLineHeightMm',
  'referenceGlyphEmMm',
  'minFontSizePt',
  'minLineHeightMm',
  'maxFontSizePt',
  'defaultFontSizePt',
] as const;

function parseTypography(
  value: unknown,
  exactKeys: (candidate: object, expected: string[]) => boolean,
): void {
  if (
    typeof value !== 'object' ||
    value === null ||
    !exactKeys(value, [...TYPOGRAPHY_KEYS])
  ) {
    throw new Error('INVALID_COMPILER_CONFIGURATION');
  }
  const typography = value as CompilerTypography;
  if (
    TYPOGRAPHY_KEYS.some(
      (key) => !Number.isFinite(typography[key]) || typography[key] <= 0,
    ) ||
    typography.minFontSizePt >= typography.referenceFontSizePt ||
    typography.referenceFontSizePt > typography.maxFontSizePt ||
    typography.minLineHeightMm >= typography.referenceLineHeightMm ||
    typography.defaultFontSizePt < typography.minFontSizePt ||
    typography.defaultFontSizePt > typography.maxFontSizePt
  ) {
    throw new Error('INVALID_COMPILER_CONFIGURATION');
  }
}

/** Clamps a Word size to the supported range of the configuration. */
export function clampFontSizePt(
  fontSizePt: number,
  typography: CompilerTypography,
): number {
  return Math.min(
    typography.maxFontSizePt,
    Math.max(typography.minFontSizePt, fontSizePt),
  );
}

/**
 * Line height for a Word size: `min` pt → `minLineHeightMm` (half a line),
 * `reference` pt → `referenceLineHeightMm` (one line), linear in between,
 * proportional above the reference.
 */
export function lineHeightForFontSizeMm(
  fontSizePt: number,
  typography: CompilerTypography,
): number {
  const size = clampFontSizePt(fontSizePt, typography);
  const {
    minFontSizePt: minPt,
    referenceFontSizePt: refPt,
    minLineHeightMm: minMm,
    referenceLineHeightMm: refMm,
  } = typography;
  if (size >= refPt) return (refMm * size) / refPt;
  return minMm + ((size - minPt) * (refMm - minMm)) / (refPt - minPt);
}
