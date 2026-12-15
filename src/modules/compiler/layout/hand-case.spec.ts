import type { NormalizedParagraph } from '../compilation.types.js';
import { handCase, SLIP_EVERY_WORDS, withSlips } from './hand-case.js';

const paragraph = (text: string, bold = false): NormalizedParagraph => ({
  kind: 'paragraph',
  sourceReference: 'p',
  runs: [
    {
      text,
      category: 'MAIN_TEXT',
      bold,
      italic: false,
      underline: false,
      color: null,
      sourceReference: 'r',
    },
  ],
});

describe('hand case', () => {
  it('writes a line typed in capitals as a sentence, Latin kept', () => {
    const written = handCase(
      paragraph('ФОРМЫ, REGEXP, ВАЛИДАЦИЯ, ПОИСК. GIT И GITHUB'),
    );
    expect(written.runs[0]!.text).toBe(
      'Формы, REGEXP, валидация, поиск. GIT и GITHUB',
    );
  });

  it('leaves ordinary text alone', () => {
    const typed = paragraph('Цель работы: расширить проект');
    expect(handCase(typed)).toBe(typed);
  });
});

describe('slips of the pen', () => {
  const text = Array.from(
    { length: SLIP_EVERY_WORDS * 30 },
    () => 'проверка',
  ).join(' ');

  it('makes rare slips of different kinds and puts each right', () => {
    const runs = withSlips(paragraph(text)).runs;
    const struck = runs.filter((run) => run.struck !== undefined);
    expect(struck.length).toBeGreaterThan(0);
    // rare: about one word in SLIP_EVERY_WORDS
    expect(struck.length).toBeLessThan(
      (text.split(' ').length * 3) / SLIP_EVERY_WORDS,
    );
    expect(new Set(struck.map((run) => run.struck)).size).toBeGreaterThan(2);
    for (const run of struck) {
      if (run.struck === 'scribble') {
        // the whole word with two letters swapped
        expect(run.text).not.toBe('проверка');
        expect([...run.text].sort().join('')).toBe(
          [...'проверка'].sort().join(''),
        );
      } else if (run.struck === 'insert') {
        // a missed letter written in above the word
        expect(run.text).toHaveLength(1);
        expect(run.verticalAlign).toBe('superscript');
      } else expect('проверкаь'.includes(run.text)).toBe(true);
    }
    // what is struck out goes, what is written in stays: the text is the same
    expect(
      runs
        .filter((run) => run.struck === undefined || run.struck === 'insert')
        .map((run) => run.text)
        .join('')
        .replace(/ {2,}/g, ' '),
    ).toBe(text);
  });

  it('never slips in a title or a short line', () => {
    expect(
      withSlips(paragraph(text, true)).runs.some(
        (run) => run.struck !== undefined,
      ),
    ).toBe(false);
    const short = paragraph('Проверка документации');
    expect(withSlips(short)).toBe(short);
  });
});

describe('slips of the pen in English', () => {
  const struckIn = (text: string) =>
    withSlips(paragraph(text)).runs.filter((run) => run.struck !== undefined);

  it('slips in English words too, and keeps the text', () => {
    const text = Array.from(
      { length: SLIP_EVERY_WORDS * 30 },
      () => 'yesterday',
    ).join(' ');
    const runs = withSlips(paragraph(text)).runs;
    const struck = runs.filter((run) => run.struck !== undefined);
    expect(struck.length).toBeGreaterThan(0);
    for (const run of struck)
      if (run.struck === 'line')
        // a false start or the last letter doubled, never a Russian «ь»
        expect('yesterday'.includes(run.text)).toBe(true);
    expect(
      runs
        .filter((run) => run.struck === undefined || run.struck === 'insert')
        .map((run) => run.text)
        .join('')
        .replace(/ {2,}/g, ' '),
    ).toBe(text);
  });

  it('never slips in abbreviations, code, addresses or contractions', () => {
    for (const word of [
      'GITHUB',
      'getUserName',
      'user_name',
      'example.com',
      'mail@domain',
      "couldn't",
      'path/to/folder',
    ])
      expect(
        struckIn(
          Array.from({ length: SLIP_EVERY_WORDS * 30 }, () => word).join(' '),
        ),
      ).toHaveLength(0);
  });
});
