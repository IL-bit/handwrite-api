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

  const emMm = Math.min(
    (grid.xHeightMm * units) / Math.max(xHeight, 1),
    (grid.maxAscentMm * units) / Math.max(ascent, 1),
  );
  return {
    emMm,
    xHeightMm: (xHeight / units) * emMm,
    emBottomOffsetMm: grid.lineHeightMm + ((units - baseline) / units) * emMm,
    inkBottomOffsetMm: grid.lineHeightMm + (descent / units) * emMm,
  };
}
