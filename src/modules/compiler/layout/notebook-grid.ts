import type {
  HandwritingAsset,
  HandwritingGlyph,
  HandwritingGlyphVariant,
  NotebookGrid,
} from '../compilation.types.js';
import { cursiveVariant, isCursiveLetter } from '../handwriting/cursive.js';

/**
 * Lowercase letters without ascenders or descenders: their height is the
 * x-height of the handwriting, the bottom of their ink is the baseline.
 */
const X_HEIGHT_LETTERS = [...'аеиклмнопстхшыьэюяacemnorsuvwxz'];

export interface NotebookMetrics {
  /** Glyph em box height on the sheet (font units → mm). */
  emMm: number;
  /** Height of a lowercase letter on the sheet. */
  xHeightMm: number;
  /** Distance from the line top to the bottom of the em box. */
  emBottomOffsetMm: number;
  /** Distance from the line top to the lowest ink of the line (descenders). */
  inkBottomOffsetMm: number;
}

function inkExtent(
  variant: HandwritingGlyphVariant,
): { top: number; bottom: number } | null {
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const stroke of variant.strokes) {
    for (const point of stroke.points) {
      top = Math.min(top, point.y);
      bottom = Math.max(bottom, point.y);
    }
  }
  return Number.isFinite(top) ? { top, bottom } : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** The forms the compiler may write for a character in this style. */
function writtenVariants(
  glyph: HandwritingGlyph,
  cursive: boolean,
): HandwritingGlyphVariant[] {
  const joined =
    cursive && isCursiveLetter(glyph.unicodeSequence)
      ? cursiveVariant(glyph)
      : undefined;
  if (joined !== undefined) return [joined];
  const print = glyph.variants.filter(
    (variant) => variant.cursive === undefined,
  );
  return print.length > 0 ? print : glyph.variants;
}

/** How a hand sits in its em box, in font units (y grows down). */
export interface HandMeasure {
  units: number;
  /** Bottom of the lowercase letters. */
  baseline: number;
  /** Height of a lowercase letter. */
  xHeight: number;
  /** Highest ink above the baseline among the characters written. */
  ascent: number;
  /** Lowest ink below the baseline among the characters written. */
  descent: number;
}

/**
 * Measures the hand by its ink, not by its em box: a traced template hand
 * uses a small part of its em (lowercase about 0.15 em, a font about 0.45),
 * so sizing it by the em writes it far smaller than the document asks.
 */
export function measureHand(
  asset: HandwritingAsset,
  cursive: boolean,
  characters: Iterable<string>,
): HandMeasure {
  const glyphs = new Map(
    asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
  );
  const units = asset.unitsPerEm;
  const xLetters = X_HEIGHT_LETTERS.flatMap((character) => {
    const glyph = glyphs.get(character);
    const variant =
      glyph === undefined ? undefined : writtenVariants(glyph, cursive)[0];
    const extent = variant === undefined ? null : inkExtent(variant);
    return extent === null ? [] : [extent];
  });
  const baseline =
    median(xLetters.map((extent) => extent.bottom)) ?? units * 0.714;
  const xHeight =
    median(xLetters.map((extent) => extent.bottom - extent.top)) ?? units * 0.3;

  let ascent = xHeight;
  let descent = 0;
  for (const character of new Set(characters)) {
    const glyph = glyphs.get(character);
    if (glyph === undefined) continue;
    for (const variant of writtenVariants(glyph, cursive)) {
      const extent = inkExtent(variant);
      if (extent === null) continue;
      ascent = Math.max(ascent, baseline - extent.top);
      descent = Math.max(descent, extent.bottom - baseline);
    }
  }
  return { units, baseline, xHeight, ascent, descent };
}

/**
 * Sizes for a hand whose lowercase letters are `xHeightMm` tall, capped so
 * nothing rises more than `maxAscentMm` above the baseline, with the
 * baseline `baselineMm` below the line top.
 */
function fitHand(
  hand: HandMeasure,
  xHeightMm: number,
  maxAscentMm: number,
  baselineMm: number,
): NotebookMetrics {
  const { units } = hand;
  const emMm = Math.min(
    (xHeightMm * units) / Math.max(hand.xHeight, 1),
    (maxAscentMm * units) / Math.max(hand.ascent, 1),
  );
  return {
    emMm,
    xHeightMm: (hand.xHeight / units) * emMm,
    emBottomOffsetMm: baselineMm + ((units - hand.baseline) / units) * emMm,
    inkBottomOffsetMm: baselineMm + (hand.descent / units) * emMm,
  };
}

/**
 * Notebook writing (A5 sheets and notebooks): every line is
 * `grid.lineHeightMm` tall and its handwriting baseline lies on the bottom
 * of the line; a lowercase letter is `grid.xHeightMm` tall. The size is
 * reduced when the tallest character of the document would rise more than
 * `grid.maxAscentMm` above the baseline — the first line starts at the top
 * edge of the writing area and nothing may go above it.
 */
export function notebookMetrics(
  asset: HandwritingAsset,
  grid: NotebookGrid,
  cursive: boolean,
  characters: Iterable<string>,
): NotebookMetrics {
  return fitHand(
    measureHand(asset, cursive, characters),
    grid.xHeightMm,
    grid.maxAscentMm,
    grid.lineHeightMm,
  );
}

/**
 * A Word line, `lineHeightMm` tall, as Word sets it: the baseline at
 * `WORD_BASELINE_SHARE` of the line, lowercase letters
 * `WORD_X_HEIGHT_SHARE` of it (Times New Roman: x-height 0.448 em, ascent
 * 0.891 em, single line 1.15 em). Nothing rises above the line top.
 */
export const WORD_X_HEIGHT_SHARE = 0.39;
export const WORD_BASELINE_SHARE = 0.775;

export function wordLineMetrics(
  hand: HandMeasure,
  lineHeightMm: number,
): NotebookMetrics {
  const baselineMm = WORD_BASELINE_SHARE * lineHeightMm;
  return fitHand(
    hand,
    WORD_X_HEIGHT_SHARE * lineHeightMm,
    baselineMm,
    baselineMm,
  );
}
