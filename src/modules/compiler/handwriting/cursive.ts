import type {
  HandwritingAsset,
  HandwritingGlyph,
  HandwritingGlyphVariant,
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
