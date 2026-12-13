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
export const SLIP_EVERY_WORDS = 35;
/** Share of slips scribbled over as a whole word written wrong. */
export const SLIP_SCRIBBLE_SHARE = 0.35;
/** Share of slips covered with a blot. */
export const SLIP_BLOT_SHARE = 0.2;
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
      if (word.length < SLIP_MIN_LETTERS || share(key) >= 1 / SLIP_EVERY_WORDS)
        continue;
      const pick = share(`${key}:kind`);
      const kind: SlipKind =
        pick < SLIP_SCRIBBLE_SHARE
          ? 'scribble'
          : pick < SLIP_SCRIBBLE_SHARE + SLIP_BLOT_SHARE
            ? 'blot'
            : 'line';
      // a word written wrong in full (two letters swapped) is scribbled
      // over; a blot covers a letter or two; a line strikes a false start
      const swap = 1 + Math.floor(share(`${key}:swap`) * (word.length - 3));
      const begun =
        kind === 'scribble'
          ? word.slice(0, swap) +
            word[swap + 1]! +
            word[swap]! +
            word.slice(swap + 2)
          : word.slice(
              0,
              (kind === 'blot' ? 1 : 2) + Math.floor(share(`${key}:n`) * 2),
            );
      const at = match.index - offset;
      if (at > 0) runs.push({ ...run, text: rest.slice(0, at) });
      runs.push({ ...run, text: begun, struck: kind });
      runs.push({ ...run, text: ' ' });
      rest = rest.slice(at);
      offset = match.index;
    }
    if (rest.length > 0) runs.push({ ...run, text: rest });
  }
  return { ...block, runs };
}
