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
    { length: SLIP_EVERY_WORDS * 6 },
    (_, index) => `проверка${index}`,
  ).join(' ');

  it('writes some long words wrong, covers the slip and writes them again', () => {
    const runs = withSlips(paragraph(text)).runs;
    const struck = runs.filter((run) => run.struck !== undefined);
    expect(struck.length).toBeGreaterThan(0);
    const kinds = new Set(struck.map((run) => run.struck));
    expect(kinds.size).toBeGreaterThan(1);
    for (const run of struck) {
      if (run.struck === 'scribble') {
        // the whole word with two letters swapped
        expect(run.text).not.toBe('проверка');
        expect([...run.text].sort().join('')).toBe(
          [...'проверка'].sort().join(''),
        );
      } else expect('проверка'.startsWith(run.text)).toBe(true);
    }
    // without the slips the text is the same
    expect(
      runs
        .map((run, index) =>
          run.struck !== undefined || runs[index - 1]?.struck !== undefined
            ? ''
            : run.text,
        )
        .join(''),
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
