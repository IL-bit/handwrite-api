import type {
  HandwritingAsset,
  HandwritingGlyphVariant,
} from '../compilation.types.js';

/**
 * Template cells of punctuation are small and the tracer does not always
 * keep where the mark sat on the line: a comma comes out inside the
 * x-height like an apostrophe, a full stop in the middle of the letters,
 * the upper dot of a colon above them, a hyphen near the top of the
 * letters. On the sheet a hand puts them on the line: the dot of «.», «:»,
 * «!», «?» on the baseline, the tail of «,» and «;» hanging below it, a
 * hyphen or a dash across the middle of the small letters.
 */

/** Marks that end on the baseline. */
const ON_BASELINE = new Set([...'.:!?…']);
/** Marks whose tail hangs below the baseline. */
const BELOW_BASELINE = new Set([...',;']);
/** Marks written across the middle of the x-height. */
const MID_LINE = new Set([...'-‐‑–—']);
/** How far a comma's tail hangs under the line (share of the x-height). */
export const COMMA_DROP_SHARE = 0.35;
/** A mark this close to its place (share of the x-height) is left alone. */
const TOLERANCE_SHARE = 0.1;
/** Lowercase letters without ascenders or descenders, print forms. */
const BODY_LETTERS = new Set([...'acemnorsuvwxzаемнопсш']);

export interface PrintBody {
  top: number;
  baseline: number;
}

const bodyCache = new WeakMap<HandwritingAsset, PrintBody | null>();

/** Median top and bottom of the print lowercase letters of a hand. */
export function printBody(asset: HandwritingAsset): PrintBody | undefined {
  const cached = bodyCache.get(asset);
  if (cached !== undefined) return cached ?? undefined;
  const tops: number[] = [];
  const bottoms: number[] = [];
  for (const glyph of asset.glyphs) {
    if (!BODY_LETTERS.has(glyph.unicodeSequence)) continue;
    for (const variant of glyph.variants) {
      if (variant.cursive !== undefined) continue;
      const ys = variant.strokes.flatMap((stroke) =>
        stroke.points.map((point) => point.y),
      );
      if (ys.length === 0) continue;
      tops.push(Math.min(...ys));
      bottoms.push(Math.max(...ys));
    }
  }
  const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const body =
    tops.length < 3 ? null : { top: median(tops), baseline: median(bottoms) };
  bodyCache.set(asset, body);
  return body ?? undefined;
}

/**
 * Vertical shift (font units, positive is down) that puts a punctuation
 * mark where a hand writes it; 0 for every other character.
 */
export function punctuationShift(
  character: string,
  variant: HandwritingGlyphVariant,
  body: PrintBody | undefined,
): number {
  if (body === undefined) return 0;
  const onLine = ON_BASELINE.has(character);
  const midLine = MID_LINE.has(character);
  if (!onLine && !midLine && !BELOW_BASELINE.has(character)) return 0;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const stroke of variant.strokes)
    for (const point of stroke.points) {
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    }
  if (!Number.isFinite(maxY)) return 0;
  const xHeight = body.baseline - body.top;
  if (xHeight <= 0) return 0;
  if (midLine) {
    const shift = body.baseline - xHeight / 2 - (minY + maxY) / 2;
    return Math.abs(shift) <= TOLERANCE_SHARE * xHeight ? 0 : shift;
  }
  const bottom = onLine
    ? body.baseline
    : body.baseline + COMMA_DROP_SHARE * xHeight;
  const shift = bottom - maxY;
  return Math.abs(shift) <= TOLERANCE_SHARE * xHeight ? 0 : shift;
}
