/**
 * Word's AutoCorrect turns typed quotes and dashes into typographic ones, so
 * a pasted piece of code arrives with `“x”` instead of `"x"`. A handwriting
 * has no cells for those: when the asset lacks the typographic character, it
 * is written with its plain counterpart. A character the asset has is kept.
 *
 * `— « » − ×` are not here: the template has cells for them.
 */
export const GLYPH_FALLBACKS: ReadonlyMap<string, string> = new Map([
  ['“', '"'], // “
  ['”', '"'], // ”
  ['„', '"'], // „
  ['‟', '"'], // ‟
  ['″', '"'], // ″
  ['‘', "'"], // ‘
  ['’', "'"], // ’
  ['‚', "'"], // ‚
  ['‛', "'"], // ‛
  ['′', "'"], // ′
  ['–', '-'], // – en dash
  ['‐', '-'], // ‐ hyphen
  ['‑', '-'], // ‑ non-breaking hyphen
  ['…', '...'], // …
  [' ', ' '], // narrow no-break space
  [' ', ' '], // thin space
  [' ', ' '], // figure space
  ['​', ''], // zero-width space
  ['⁠', ''], // word joiner
  ['﻿', ''], // zero-width no-break space
]);

/** Replaces characters missing from the asset by their plain counterparts. */
export function withGlyphFallbacks(
  text: string,
  hasGlyph: (character: string) => boolean,
): string {
  let result = '';
  for (const character of text) {
    const fallback = GLYPH_FALLBACKS.get(character);
    result +=
      fallback !== undefined && !hasGlyph(character) ? fallback : character;
  }
  return result;
}

/** «{» U+007B — for failure details shown to the operator. */
export function describeCharacter(character: string): string {
  const code = (character.codePointAt(0) ?? 0)
    .toString(16)
    .toUpperCase()
    .padStart(4, '0');
  return `«${character}» U+${code}`;
}
