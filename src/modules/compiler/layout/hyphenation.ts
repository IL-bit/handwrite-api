/**
 * Word hyphenation for Russian and Kyrgyz (Cyrillic): syllable rules as
 * taught at school — a break never leaves one letter on a line, every part
 * has a vowel, «й», «ь», «ъ» stay with the letter before them. English and
 * source code are never hyphenated: such a word moves to the next line.
 */

const VOWELS = new Set([...'аеёиоуыэюяөү']);
/** Letters that never start a new line: they belong to the letter before. */
const ATTACHED = new Set([...'йьъ']);
const CYRILLIC_WORD =
  /^([^\p{L}\p{N}]*)([абвгдеёжзийклмнопрстуфхцчшщъыьэюяңөү]+)([^\p{L}\p{N}]*)$/iu;

type Kind = 'V' | 'C' | 'X';

function kindOf(letter: string): Kind {
  if (VOWELS.has(letter)) return 'V';
  if (ATTACHED.has(letter)) return 'X';
  return 'C';
}

/**
 * Break positions inside a lowercase Cyrillic word: `i` means the word may be
 * split as `word.slice(0, i) + '-'` / `word.slice(i)`.
 */
export function syllableBreaks(word: string): number[] {
  const letters = [...word.toLowerCase()];
  const kinds = letters.map(kindOf);
  const at = (index: number): Kind | undefined => kinds[index];
  const hasVowel = (from: number, to: number) =>
    kinds.slice(from, to).includes('V');
  const breaks: number[] = [];
  for (let p = 2; p <= letters.length - 2; p += 1) {
    if (at(p) === 'X') continue;
    if (!hasVowel(0, p) || !hasVowel(p, letters.length)) continue;
    const pattern = (left: string, right: string) =>
      [...left].every((kind, index) => at(p - left.length + index) === kind) &&
      [...right].every((kind, index) => at(p + index) === kind);
    if (
      at(p - 1) === 'X' ||
      pattern('V', 'V') ||
      pattern('VC', 'CV') ||
      pattern('CV', 'CV') ||
      pattern('VC', 'CCV') ||
      pattern('VCC', 'CCV') ||
      pattern('VCC', 'CV')
    ) {
      breaks.push(p);
    }
  }
  return breaks;
}

/**
 * Where a text segment (a word with its punctuation, e.g. «работа,») may be
 * hyphenated, as indexes into its characters; empty for non-Cyrillic words.
 */
export function hyphenationPoints(segment: readonly string[]): number[] {
  const match = CYRILLIC_WORD.exec(segment.join(''));
  if (match === null) return [];
  const leading = [...match[1]!].length;
  return syllableBreaks(match[2]!).map((index) => leading + index);
}
