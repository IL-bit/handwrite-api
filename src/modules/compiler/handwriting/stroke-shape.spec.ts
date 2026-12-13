import type {
  HandwritingAsset,
  HandwritingGlyphVariant,
} from '../compilation.types.js';
import { cutsThroughInk } from './handwriting-engine.js';
import {
  LETTER_RISE_SPREAD,
  letterVariation,
  shiftStrokes,
  smoothTrace,
  STROKE_SHIFT_EM,
} from './natural-variation.js';
import {
  COMMA_DROP_SHARE,
  printBody,
  punctuationShift,
} from './punctuation.js';
import { chainStrokes } from './stroke-chain.js';

type Stroke = HandwritingGlyphVariant['strokes'][0];

const line = (...points: Array<[number, number]>): Stroke => ({
  closed: false,
  points: points.map(([x, y]) => ({ x, y })),
});

describe('whole letter strokes', () => {
  it('chains pieces of a traced letter whose ends meet into one movement', () => {
    // «т»: the bar broken at the stem, the stem hanging from the junction
    const strokes = [
      line([100, 500], [300, 500]),
      line([300, 500], [500, 500]),
      line([300, 500], [300, 700]),
    ];
    const chained = chainStrokes(strokes, 1000);
    expect(chained.length).toBeLessThan(strokes.length);
    // the bar halves continue each other straight, so they are joined first
    const bar = chained.find((stroke) =>
      stroke.points.every((point) => point.y === 500),
    );
    expect(bar?.points.map((point) => point.x).sort((a, b) => a - b)).toEqual([
      100, 300, 500,
    ]);
  });

  it('keeps pieces that do not touch and closed loops apart', () => {
    const ring: Stroke = {
      closed: true,
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 0, y: 0 },
      ],
    };
    const strokes = [
      line([100, 500], [200, 500]),
      line([400, 500], [500, 500]),
      ring,
    ];
    expect(chainStrokes(strokes, 1000)).toHaveLength(3);
  });

  it('smooths a traced stroke without moving where the pen lands and lifts', () => {
    const zigzag = Array.from({ length: 24 }, (_, index) => ({
      xMm: index * 0.25,
      yMm: index % 2 === 0 ? 0 : 0.3,
    }));
    const smooth = smoothTrace(zigzag);
    expect(smooth[0]).toEqual(zigzag[0]);
    expect(smooth[smooth.length - 1]).toEqual(zigzag[zigzag.length - 1]);
    const quarter = Math.floor(smooth.length / 4);
    const inner = smooth
      .slice(quarter, smooth.length - quarter)
      .map((point) => point.yMm);
    // the shake is averaged out instead of drawn
    expect(Math.max(...inner) - Math.min(...inner)).toBeLessThan(0.3 * 0.7);
  });
});

describe('punctuation on the line', () => {
  const body = (y0: number, y1: number): HandwritingGlyphVariant => ({
    id: 'default',
    strokes: [line([100, y0], [100, y1])],
  });
  const asset = {
    unitsPerEm: 1000,
    glyphs: [...'aeo'].map((letter) => ({
      unicodeSequence: letter,
      variants: [body(565, 695)],
    })),
  } as unknown as HandwritingAsset;

  it('measures the x-height band of the print letters', () => {
    expect(printBody(asset)).toEqual({ top: 565, baseline: 695 });
  });

  it('puts a full stop on the baseline and hangs a comma below it', () => {
    const band = printBody(asset);
    const stop = body(630, 641);
    expect(641 + punctuationShift('.', stop, band)).toBe(695);
    const comma = body(593, 689);
    expect(689 + punctuationShift(',', comma, band)).toBeCloseTo(
      695 + COMMA_DROP_SHARE * 130,
    );
  });

  it('writes a hyphen and a dash across the middle of the small letters', () => {
    const band = printBody(asset);
    // the traced hyphen sits near the top of the letters (565..695)
    const hyphen = body(586, 594);
    expect(590 + punctuationShift('-', hyphen, band)).toBe(630);
    expect(590 + punctuationShift('—', hyphen, band)).toBe(630);
    expect(punctuationShift('-', body(626, 634), band)).toBe(0);
  });

  it('leaves letters and marks already in place alone', () => {
    const band = printBody(asset);
    expect(punctuationShift('a', body(400, 500), band)).toBe(0);
    expect(punctuationShift('.', body(685, 697), band)).toBe(0);
  });
});

describe('letter variation', () => {
  it('keeps the feet of a varied letter on its line', () => {
    const unitsPerEm = 1000;
    const pivot = { x: 0, y: 0 };
    // only the letter's own rise moves its foot line
    const limit = LETTER_RISE_SPREAD * unitsPerEm + 1e-9;
    for (const key of ['а', 'о', 'м', 'д', 'ш', 'ю', 'х', 'я']) {
      const vary = letterVariation(`seed:${key}`, unitsPerEm, pivot);
      const feet = [0, 100, 200, 300, 400, 500, 600].map(
        (x) => vary({ x, y: 0 }).y,
      );
      expect(Math.max(...feet.map(Math.abs))).toBeLessThanOrEqual(limit);
    }
  });

  it('gives each copy of a letter proportions of its own', () => {
    const unitsPerEm = 1000;
    const band = { top: 550, baseline: 700 };
    const widths = Array.from({ length: 12 }, (_, index) => {
      const vary = letterVariation(
        `seed:copy:${index}`,
        unitsPerEm,
        { x: 0, y: 700 },
        undefined,
        band,
      );
      return vary({ x: 100, y: 625 }).x - vary({ x: -100, y: 625 }).x;
    });
    expect(Math.max(...widths) - Math.min(...widths)).toBeGreaterThan(20);
  });

  it('keeps the line and the top of the lowercase band in place', () => {
    const band = { top: 550, baseline: 700 };
    for (const key of ['a', 'e', 's', 't']) {
      const vary = letterVariation(
        `seed:${key}`,
        1000,
        { x: 0, y: 700 },
        undefined,
        band,
      );
      expect(Math.abs(vary({ x: 0, y: 700 }).y - 700)).toBeLessThanOrEqual(
        LETTER_RISE_SPREAD * 1000 + 1e-9,
      );
    }
  });

  it('moves the further strokes of a letter, not the first', () => {
    const strokes = [
      {
        closed: false,
        points: [
          { x: 0, y: 0 },
          { x: 0, y: 100 },
        ],
      },
      {
        closed: false,
        points: [
          { x: -50, y: 30 },
          { x: 50, y: 30 },
        ],
      },
    ];
    const moved = shiftStrokes(strokes, 'seed:t', 1000, 1);
    expect(moved[0]).toBe(strokes[0]);
    const shift = Math.hypot(
      moved[1]!.points[0]!.x - -50,
      moved[1]!.points[0]!.y - 30,
    );
    expect(shift).toBeGreaterThan(0);
    expect(shift).toBeLessThanOrEqual(
      STROKE_SHIFT_EM * 1000 * Math.SQRT2 + 1e-9,
    );
  });
});

describe('a join into an open letter', () => {
  const c = [
    [
      { xMm: 9.7, yMm: 5.7 },
      { xMm: 8.5, yMm: 5.8 },
      { xMm: 7.6, yMm: 7.4 },
      { xMm: 8.2, yMm: 9.0 },
      { xMm: 10.1, yMm: 9.0 },
    ],
  ];

  it('knows a join that cuts through «с» on its way to the top', () => {
    expect(
      cutsThroughInk({ xMm: 4.8, yMm: 9.8 }, { xMm: 9.7, yMm: 5.7 }, c),
    ).toBe(true);
  });

  it('lets a join that arrives from outside pass', () => {
    expect(
      cutsThroughInk({ xMm: 4.8, yMm: 5.0 }, { xMm: 9.7, yMm: 5.7 }, c),
    ).toBe(false);
  });
});
