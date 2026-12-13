import type { NormalizedParagraph, SlipKind } from '../compilation.types.js';

/** Fewest Cyrillic letters for a line to count as typed in capitals. */
export const CAPS_LINE_MIN_LETTERS = 6;

const CYRILLIC = /[А-ЯЁа-яё]/;
const CYRILLIC_LOWER = /[а-яё]/;

/**
 * A line typed in capitals (a title: «ЛАБОРАТОРНАЯ РАБОТА №13») is written
 * by hand as a sentence: a capital at its start and after a full stop, the
 * rest in joined lowercase. Joined capitals one after another never join
 * and read as a machine. Latin words (REGEXP, GIT) keep their capitals.
 */
export function handCase(block: NormalizedParagraph): NormalizedParagraph {
  const text = block.runs.map((run) => run.text).join('');
  const cyrillic = [...text].filter((character) => CYRILLIC.test(character));
  if (
    cyrillic.length < CAPS_LINE_MIN_LETTERS ||
    cyrillic.some((character) => CYRILLIC_LOWER.test(character))
  )
    return block;
  let sentenceStart = true;
  const runs = block.runs.map((run) => {
    let written = '';
    for (const character of run.text) {
      if (/\p{L}/u.test(character)) {
        written +=
          !sentenceStart && CYRILLIC.test(character)
            ? character.toLowerCase()
            : character;
        sentenceStart = false;
      } else {
        written += character;
        if (/[.!?\n]/.test(character)) sentenceStart = true;
      }
    }
    return { ...run, text: written };
  });
  return { ...block, runs };
}

/** On average one slip of the pen in this many long words of body text. */
export const SLIP_EVERY_WORDS = 90;
/**
 * Kinds of slips and how often each comes (shares add up to 1): a false
 * start struck through, a word written twice and the second copy struck,
 * a wrong word scribbled over, a blot, an extra letter struck, a missed
 * letter written in above the word with a caret.
 */
export const SLIP_SHARES = [
  ['start', 0.18],
  ['repeat', 0.2],
  ['scribble', 0.14],
  ['blot', 0.1],
  ['extra', 0.16],
  ['missed', 0.22],
] as const;
/** Paragraphs shorter than this (characters) never get a slip. */
export const SLIP_MIN_PARAGRAPH_CHARACTERS = 60;
/** Words at least this long can be started wrong and crossed out. */
export const SLIP_MIN_LETTERS = 6;

/** Steady number in [0, 1) for a text (FNV-1a). */
function share(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0x100000000;
}

const VOWELS = 'аеёиоуыэюяАЕЁИОУЫЭЮЯ';

/** The runs that write `word` with a slip of the pen of a kind chosen by `key`. */
function slip(
  run: NormalizedParagraph['runs'][number],
  word: string,
  key: string,
): NormalizedParagraph['runs'] {
  let pick = share(`${key}:kind`);
  let kind: (typeof SLIP_SHARES)[number][0] = 'start';
  for (const [name, part] of SLIP_SHARES) {
    kind = name;
    if (pick < part) break;
    pick -= part;
  }
  const text = (value: string, struck?: SlipKind) =>
    struck === undefined
      ? { ...run, text: value }
      : { ...run, text: value, struck };
  const n = share(`${key}:n`);
  switch (kind) {
    case 'repeat':
      return [text(word), text(' '), text(word, 'line')];
    case 'scribble': {
      // the whole word, two letters swapped, hidden under a scribble
      const at = 1 + Math.floor(n * (word.length - 3));
      const wrong =
        word.slice(0, at) + word[at + 1]! + word[at]! + word.slice(at + 2);
      return [text(wrong, 'scribble'), text(' '), text(word)];
    }
    case 'blot':
      return [
        text(word.slice(0, 1 + Math.floor(n * 2)), 'blot'),
        text(' '),
        text(word),
      ];
    case 'extra': {
      // «ь» after a consonant at the end, or a letter doubled, struck out
      const last = word.at(-1)!;
      const extra = VOWELS.includes(last) || last === 'ь' ? last : 'ь';
      return [text(word), text(extra, 'line')];
    }
    case 'missed': {
      // a letter left out and written in above, with a caret under it
      const at = 1 + Math.floor(n * (word.length - 2));
      return [
        text(word.slice(0, at)),
        { ...text(word[at]!, 'insert'), verticalAlign: 'superscript' },
        text(word.slice(at + 1)),
      ];
    }
    default:
      return [
        text(word.slice(0, 2 + Math.floor(n * 2)), 'line'),
        text(' '),
        text(word),
      ];
  }
}

/**
 * Slips of the pen: now and then a long word of body text is begun, its
 * first letters crossed out and the word written again after them, as a
 * hand does that runs ahead of itself. Always the same for one document.
 */
export function withSlips(block: NormalizedParagraph): NormalizedParagraph {
  // running text only: titles and short lines are written with care
  if (
    block.kind !== 'paragraph' ||
    block.runs.reduce((length, run) => length + run.text.length, 0) <
      SLIP_MIN_PARAGRAPH_CHARACTERS
  )
    return block;
  const runs: NormalizedParagraph['runs'] = [];
  for (const run of block.runs) {
    // titles (bold) are written with care: no slips there
    if (run.category !== 'MAIN_TEXT' || run.bold || run.struck !== undefined) {
      runs.push(run);
      continue;
    }
    let rest = run.text;
    let offset = 0;
    const words = /[А-ЯЁа-яё]+/g;
    let match: RegExpExecArray | null;
    while ((match = words.exec(run.text)) !== null) {
      const word = match[0];
      const key = `${run.sourceReference}:${match.index}:${word}`;
      if (
        word.length < SLIP_MIN_LETTERS ||
        share(key) >= 1 / SLIP_EVERY_WORDS ||
        // a word run on into digits or Latin (a name, a version) is left be
        /[\p{L}\p{N}]/u.test(run.text[match.index + word.length] ?? '')
      )
        continue;
      const at = match.index - offset;
      if (at > 0) runs.push({ ...run, text: rest.slice(0, at) });
      runs.push(...slip(run, word, key));
      // the word is written by the slip
      rest = rest.slice(at + word.length);
      offset = match.index + word.length;
    }
    if (rest.length > 0) runs.push({ ...run, text: rest });
  }
  return { ...block, runs };
}
