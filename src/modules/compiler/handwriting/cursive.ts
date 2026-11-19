import type {
  HandwritingAsset,
  HandwritingGlyph,
  HandwritingGlyphVariant,
  HandwritingStroke,
  Point,
} from '../compilation.types.js';

/** Letters written joined in «пропись»: Russian and Kyrgyz Cyrillic only. */
export const CURSIVE_UPPERCASE = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯҢӨҮ';
export const CURSIVE_LOWERCASE = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюяңөү';
export const CURSIVE_LETTERS: ReadonlySet<string> = new Set([
  ...CURSIVE_UPPERCASE,
  ...CURSIVE_LOWERCASE,
]);

/**
 * Capitals that end away from the baseline and are not joined to the next
 * letter in school «пропись» (the next letter starts with its own stroke).
 */
export const NON_CONNECTING_CAPITALS: ReadonlySet<string> = new Set([...'ГПТ']);

export function isCursiveLetter(character: string): boolean {
  return CURSIVE_LETTERS.has(character);
}

/** The joined-writing form of a glyph, if the asset has one. */
export function cursiveVariant(
  glyph: HandwritingGlyph,
):
  | (HandwritingGlyphVariant &
      Required<Pick<HandwritingGlyphVariant, 'cursive'>>)
  | undefined {
  return glyph.variants.find(
    (
      variant,
    ): variant is HandwritingGlyphVariant &
      Required<Pick<HandwritingGlyphVariant, 'cursive'>> =>
      variant.cursive !== undefined,
  );
}

/** Variants usable for print text (never the joined-writing forms). */
export function printVariants(
  glyph: HandwritingGlyph,
): HandwritingGlyphVariant[] {
  return glyph.variants.filter((variant) => variant.cursive === undefined);
}

/** True when every Russian/Kyrgyz letter of the asset has a cursive form. */
export function assetSupportsCursive(asset: HandwritingAsset): boolean {
  const glyphs = new Map(
    asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
  );
  return [...CURSIVE_LETTERS].every((letter) => {
    const glyph = glyphs.get(letter);
    return glyph !== undefined && cursiveVariant(glyph) !== undefined;
  });
}

/** Whether `next` is joined to `previous` inside one word. */
export function connects(previous: string, next: string): boolean {
  return (
    isCursiveLetter(previous) &&
    isCursiveLetter(next) &&
    !NON_CONNECTING_CAPITALS.has(previous) &&
    // a capital always starts with its own stroke
    next === next.toLowerCase()
  );
}

/** Below this gap the letters already touch: no connector is drawn. */
export const CONNECTOR_MIN_GAP_MM = 0.05;

/**
 * Smooth joining stroke from the exit of one letter to the entry of the
 * next: a cubic curve leaving and entering horizontally, so a small height
 * difference between the anchors reads as a natural pen movement.
 */
export function connectorPoints(from: Point, to: Point, steps = 8): Point[] {
  const handle = Math.max(Math.abs(to.xMm - from.xMm), 0.3) / 2;
  const c1 = { xMm: from.xMm + handle, yMm: from.yMm };
  const c2 = { xMm: to.xMm - handle, yMm: to.yMm };
  const points: Point[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const u = 1 - t;
    points.push({
      xMm:
        u * u * u * from.xMm +
        3 * u * u * t * c1.xMm +
        3 * u * t * t * c2.xMm +
        t * t * t * to.xMm,
      yMm:
        u * u * u * from.yMm +
        3 * u * u * t * c1.yMm +
        3 * u * t * t * c2.yMm +
        t * t * t * to.yMm,
    });
  }
  return points;
}

/** The written form of a letter joined to the previous one. */
export interface JoinedForm {
  strokes: HandwritingStroke[];
  /** Where the connector from the previous letter ends, in font units. */
  entry: { x: number; y: number };
  /** True when the lead-in stroke was shortened. */
  trimmed: boolean;
}

/** A stroke end closer than this to the entry anchor is the lead-in (em). */
const LEAD_IN_TOLERANCE_EM = 0.03;
/** Lead-in left before the body of the letter once shortened (em). */
const LEAD_IN_KEEP_EM = 0.03;
/**
 * Horizontal length of the connector to a shortened lead-in (em): the pen
 * goes from the previous exit straight to the body of the next letter.
 */
export const JOIN_GAP_EM = 0.06;

const joinedCache = new WeakMap<HandwritingGlyphVariant, JoinedForm>();

/**
 * The template letter carries its own lead-in from the left dot of the
 * cell, and the previous letter already ends with its tail: written one
 * after another the join would be twice as long as in real «пропись».
 * Joined to a previous letter, the lead-in is cut a little before the left
 * edge of the letter body and the connector goes there.
 */
export function joinedForm(
  variant: HandwritingGlyphVariant &
    Required<Pick<HandwritingGlyphVariant, 'cursive'>>,
  unitsPerEm: number,
): JoinedForm {
  const cached = joinedCache.get(variant);
  if (cached !== undefined) return cached;
  const entry = variant.cursive.entry;
  const original: JoinedForm = {
    strokes: variant.strokes,
    entry,
    trimmed: false,
  };
  const tolerance = LEAD_IN_TOLERANCE_EM * unitsPerEm;
  const near = (point: { x: number; y: number }) =>
    Math.hypot(point.x - entry.x, point.y - entry.y) <= tolerance;
  const isLeadIn = (stroke: HandwritingStroke) =>
    !stroke.closed &&
    stroke.points.length >= 2 &&
    (near(stroke.points[0]!) || near(stroke.points.at(-1)!));
  const body = variant.strokes.filter((stroke) => !isLeadIn(stroke));
  let bodyLeft = Number.POSITIVE_INFINITY;
  for (const stroke of body)
    for (const point of stroke.points) bodyLeft = Math.min(bodyLeft, point.x);
  const cutX = bodyLeft - LEAD_IN_KEEP_EM * unitsPerEm;
  if (
    body.length === variant.strokes.length ||
    !Number.isFinite(bodyLeft) ||
    entry.x >= cutX
  ) {
    joinedCache.set(variant, original);
    return original;
  }

  let newEntry: { x: number; y: number } | null = null;
  const strokes: HandwritingStroke[] = [];
  for (const stroke of variant.strokes) {
    if (!isLeadIn(stroke)) {
      strokes.push(stroke);
      continue;
    }
    // walk from the body towards the entry and stop at the cut
    const points = near(stroke.points.at(-1)!)
      ? stroke.points
      : [...stroke.points].reverse();
    const kept: { x: number; y: number }[] = [];
    for (const point of points) {
      if (point.x >= cutX) {
        kept.push(point);
        continue;
      }
      const last = kept.at(-1);
      if (last !== undefined) {
        const t = (last.x - cutX) / (last.x - point.x);
        kept.push({ x: cutX, y: last.y + (point.y - last.y) * t });
      }
      break;
    }
    if (kept.length >= 2) {
      strokes.push({ points: kept, closed: false });
      // the leftmost cut is where the pen comes in
      if (newEntry === null || kept.at(-1)!.x < newEntry.x)
        newEntry = kept.at(-1)!;
    }
  }
  const form: JoinedForm =
    newEntry === null ? original : { strokes, entry: newEntry, trimmed: true };
  joinedCache.set(variant, form);
  return form;
}
