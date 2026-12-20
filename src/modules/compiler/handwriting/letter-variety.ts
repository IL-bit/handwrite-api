import type {
  HandwritingGlyphVariant,
  HandwritingStroke,
} from '../compilation.types.js';
import { spread } from './natural-variation.js';

/**
 * A handwriting asset has one to three samples of a letter. Repeated over
 * pages of text, even three fixed shapes are easy to spot: the same loop on
 * «д», the same tail on «у». So no letter is written as a stored sample.
 * Every placement gets a shape of its own from three sources:
 *
 * 1. its shape bends (`letterVariation`) and its loops grow or shrink
 *    (`varyLoops`);
 * 2. it is a blend of two samples of the letter (`blendVariants`), when the
 *    asset has two compatible ones;
 * 3. the place it is written in (`letterContext`): the first letter of a
 *    word is neater, the end of a long word smaller and looser, and the hand
 *    tires over the pages — letters lean more, grow and vary more.
 */

/** How the place of a letter changes its variation. */
export interface LetterContext {
  /** Multiplies every random spread of the letter. */
  amount: number;
  /** Added to the letter's scale (share of the em). */
  scaleBias: number;
  /** Added to the letter's lean (shear, x per unit of height). */
  shearBias: number;
  /** Moves the letter down (+) or up (-) on its line (share of the em). */
  riseBias?: number;
}

export const NEUTRAL_CONTEXT: LetterContext = {
  amount: 1,
  scaleBias: 0,
  shearBias: 0,
};

/** Pages over which the hand gets about two thirds of its fatigue. */
export const FATIGUE_PAGES = 6;
/** Extra spread of a fully tired hand (share of the normal spread). */
export const FATIGUE_SPREAD = 0.6;
/** A fully tired hand writes this much larger (share of the em). */
export const FATIGUE_GROWTH = 0.03;
/** ... and leans this much more (shear). */
export const FATIGUE_LEAN = 0.03;
/** The first letter of a word is written with this share of the spread. */
export const WORD_START_CARE = 0.7;
/** Letters at the end of a long word: more spread ... */
export const WORD_END_LOOSENESS = 1.3;
/** ... and smaller (share of the em). */
export const WORD_END_SHRINK = 0.03;
/** A word this long or longer has a loose end. */
export const LONG_WORD_LETTERS = 5;

/**
 * Fatigue of the hand, 0 (fresh) .. 1, at a point of a page: it grows over
 * the pages and down each page. It depends on the page only (not on the
 * whole document), so a preview of page 1 looks like page 1 of the order.
 */
export function fatigue(pageNumber: number, pageShare: number): number {
  const written =
    Math.max(0, pageNumber - 1) + Math.min(1, Math.max(0, pageShare));
  return 1 - Math.exp(-written / FATIGUE_PAGES);
}

/**
 * A whole word comes out a little larger or smaller and leans a little
 * more or less than its neighbours (share of the em / shear): `wordKey`
 * names the word, so all its letters change together.
 */
export const WORD_SCALE_SPREAD = 0.05;
export const WORD_LEAN_SPREAD = 0.03;
/**
 * ... and sits a little higher or lower than the line under it (share of
 * the em): measured on written pages, the feet of words scatter around
 * the line of the row about twice as much as a ruler-straight row.
 */
export const WORD_RISE_SPREAD = 0.035;

/**
 * How far the hand strays from its samples, against the measured spreads
 * above (1 = as much as written pages do). Printed on the plotter, the full
 * spread reads as careless: letters crowd into each other and lose their
 * shape. Clients want their hand neat and readable, so it is kept at half.
 */
export const HAND_VARIATION = 0.5;

export function letterContext(
  fatigueShare: number,
  word: { index: number; length: number } | undefined,
  wordKey?: string,
): LetterContext {
  let amount = HAND_VARIATION * (1 + FATIGUE_SPREAD * fatigueShare);
  let scaleBias = FATIGUE_GROWTH * fatigueShare;
  let shearBias = FATIGUE_LEAN * fatigueShare;
  let riseBias = 0;
  if (wordKey !== undefined) {
    const [scale = 0, lean = 0, rise = 0] = spread(`${wordKey}:word`, 3);
    scaleBias += WORD_SCALE_SPREAD * scale;
    shearBias += WORD_LEAN_SPREAD * lean;
    riseBias = WORD_RISE_SPREAD * rise;
  }
  if (word !== undefined && word.length > 1) {
    if (word.index === 0) amount *= WORD_START_CARE;
    else if (
      word.length >= LONG_WORD_LETTERS &&
      word.index >= word.length - 2
    ) {
      amount *= WORD_END_LOOSENESS;
      scaleBias -= WORD_END_SHRINK;
    }
  }
  return riseBias === 0
    ? { amount, scaleBias, shearBias }
    : { amount, scaleBias, shearBias, riseBias };
}

/** Largest change of a loop's size (share of the loop). */
export const LOOP_SCALE_SPREAD = 0.045;
/** Largest change of a loop's width against its height (share). */
export const LOOP_ASPECT_SPREAD = 0.04;

/**
 * Closed strokes (the bowl of «а», «б», «д», «о») grow or shrink around
 * their own centre and get rounder or narrower. Open strokes stay: their
 * ends carry the joins.
 */
export function varyLoops(
  strokes: readonly HandwritingStroke[],
  key: string,
  amount: number,
): HandwritingStroke[] {
  return strokes.map((stroke, index) => {
    if (!stroke.closed || stroke.points.length < 3) return stroke;
    const [size = 0, aspect = 0] = spread(`${key}:loop:${index}`, 2);
    let cx = 0;
    let cy = 0;
    for (const point of stroke.points) {
      cx += point.x;
      cy += point.y;
    }
    cx /= stroke.points.length;
    cy /= stroke.points.length;
    const k = 1 + LOOP_SCALE_SPREAD * amount * size;
    const kx = k * (1 + LOOP_ASPECT_SPREAD * amount * aspect);
    const ky = k * (1 - LOOP_ASPECT_SPREAD * amount * aspect);
    return {
      closed: true,
      points: stroke.points.map((point) => ({
        x: cx + (point.x - cx) * kx,
        y: cy + (point.y - cy) * ky,
      })),
    };
  });
}

/**
 * Points a stroke is resampled to for a blend. Few points cut the corners
 * of the line between them: the blend comes out wavering, like a shaking
 * hand, so a stroke gets at least as many as a traced line has.
 */
const BLEND_MIN_POINTS = 120;
const BLEND_MAX_POINTS = 240;
/** Two samples further apart than this (em, mean) are not blended. */
export const BLEND_MAX_DISTANCE_EM = 0.25;
/** Blend weights of the second sample. */
export const BLEND_MIN_SHARE = 0.15;
export const BLEND_MAX_SHARE = 0.5;

type UnitPoint = { x: number; y: number };

function resample(points: readonly UnitPoint[], count: number): UnitPoint[] {
  const lengths = [0];
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    lengths.push(lengths[index - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = lengths.at(-1)!;
  if (total === 0)
    return Array.from({ length: count }, () => ({ ...points[0]! }));
  const result: UnitPoint[] = [];
  let segment = 1;
  for (let index = 0; index < count; index += 1) {
    const at = (total * index) / (count - 1);
    while (segment < points.length - 1 && lengths[segment]! < at) segment += 1;
    const from = lengths[segment - 1]!;
    const to = lengths[segment]!;
    const t = to === from ? 0 : (at - from) / (to - from);
    const a = points[segment - 1]!;
    const b = points[segment]!;
    result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return result;
}

function meanDistance(
  a: readonly UnitPoint[],
  b: readonly UnitPoint[],
): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1)
    sum += Math.hypot(a[index]!.x - b[index]!.x, a[index]!.y - b[index]!.y);
  return sum / a.length;
}

/** `b` reordered to run like `a`: same start, same direction. */
function aligned(
  a: readonly UnitPoint[],
  b: readonly UnitPoint[],
  closed: boolean,
): UnitPoint[] {
  if (!closed) {
    const reversed = [...b].reverse();
    return meanDistance(a, reversed) < meanDistance(a, b) ? reversed : [...b];
  }
  // a closed stroke: start at the point nearest to a's start (the last
  // point repeats the first), then pick the direction that fits better
  const ring = b.slice(0, -1);
  let start = 0;
  let best = Number.POSITIVE_INFINITY;
  for (const [index, point] of ring.entries()) {
    const distance = Math.hypot(point.x - a[0]!.x, point.y - a[0]!.y);
    if (distance < best) {
      best = distance;
      start = index;
    }
  }
  const forward = [...ring.slice(start), ...ring.slice(0, start)];
  const backward = [forward[0]!, ...forward.slice(1).reverse()];
  const close = (points: UnitPoint[]) => [...points, points[0]!];
  const candidates = [close(forward), close(backward)];
  return meanDistance(a, candidates[0]!) <= meanDistance(a, candidates[1]!)
    ? candidates[0]!
    : candidates[1]!;
}

/**
 * A new sample between two samples of a letter: `share` of the way from
 * `a` to `b`. Undefined when they cannot be matched stroke by stroke (a
 * different number of strokes, a loop against an open stroke, other
 * anchors) or are too different to mix.
 */
export function blendVariants(
  a: HandwritingGlyphVariant,
  b: HandwritingGlyphVariant,
  share: number,
  unitsPerEm: number,
): HandwritingGlyphVariant | undefined {
  if (a.strokes.length !== b.strokes.length || a.strokes.length === 0)
    return undefined;
  const anchors = (variant: HandwritingGlyphVariant) =>
    variant.cursive === undefined
      ? 'print'
      : `${variant.cursive.form ?? ''}:${variant.cursive.entry !== undefined}:${variant.cursive.exit !== undefined}`;
  if (anchors(a) !== anchors(b)) return undefined;
  const strokes: HandwritingStroke[] = [];
  let distance = 0;
  for (const [index, strokeA] of a.strokes.entries()) {
    const strokeB = b.strokes[index]!;
    if (strokeA.closed !== strokeB.closed) return undefined;
    const count = Math.min(
      BLEND_MAX_POINTS,
      Math.max(BLEND_MIN_POINTS, strokeA.points.length, strokeB.points.length),
    );
    const pointsA = resample(strokeA.points, count);
    const pointsB = aligned(
      pointsA,
      resample(strokeB.points, count),
      strokeA.closed,
    );
    distance = Math.max(distance, meanDistance(pointsA, pointsB));
    strokes.push({
      closed: strokeA.closed,
      points: pointsA.map((point, pointIndex) => ({
        x: point.x + (pointsB[pointIndex]!.x - point.x) * share,
        y: point.y + (pointsB[pointIndex]!.y - point.y) * share,
      })),
    });
  }
  if (distance > BLEND_MAX_DISTANCE_EM * unitsPerEm) return undefined;
  const mix = (p?: UnitPoint, q?: UnitPoint) =>
    p === undefined || q === undefined
      ? undefined
      : { x: p.x + (q.x - p.x) * share, y: p.y + (q.y - p.y) * share };
  if (a.cursive === undefined) return { id: a.id, strokes };
  const entry = mix(a.cursive.entry, b.cursive?.entry);
  const exit = mix(a.cursive.exit, b.cursive?.exit);
  return {
    id: a.id,
    strokes,
    cursive: {
      ...(a.cursive.form === undefined ? {} : { form: a.cursive.form }),
      ...(entry === undefined ? {} : { entry }),
      ...(exit === undefined ? {} : { exit }),
    },
  };
}

/** Samples a variant can be blended with: same kind, same anchors. */
export function blendPartners(
  variant: HandwritingGlyphVariant,
  variants: readonly HandwritingGlyphVariant[],
): HandwritingGlyphVariant[] {
  return variants.filter(
    (other) =>
      other !== variant &&
      (other.cursive === undefined) === (variant.cursive === undefined) &&
      (variant.cursive === undefined ||
        (other.cursive?.form ?? 'medial') ===
          (variant.cursive.form ?? 'medial')),
  );
}

/**
 * Whether an asset is a traced hand (single-line strokes) and not an
 * outline font: an outline letter is closed contours only. Print text of a
 * traced hand varies like «пропись»; an outline font is left as it is.
 */
export function isTracedHand(
  glyphs: ReadonlyArray<{ variants: readonly HandwritingGlyphVariant[] }>,
): boolean {
  let open = 0;
  let total = 0;
  for (const glyph of glyphs)
    for (const variant of glyph.variants)
      for (const stroke of variant.strokes) {
        total += 1;
        if (!stroke.closed) open += 1;
      }
  return total > 0 && open / total >= 0.5;
}
