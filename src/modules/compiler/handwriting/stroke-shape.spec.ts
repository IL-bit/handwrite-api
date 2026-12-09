import type {
  HandwritingAsset,
  HandwritingGlyphVariant,
} from '../compilation.types.js';
import {
  LETTER_RISE_SPREAD,
  SHAPE_WOBBLE_EM,
  letterVariation,
  smoothTrace,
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
    // only the letter's own rise and the short wobble move its foot line
    const limit = (LETTER_RISE_SPREAD + 2 * SHAPE_WOBBLE_EM) * unitsPerEm;
    for (const key of ['а', 'о', 'м', 'д', 'ш', 'ю', 'х', 'я']) {
      const vary = letterVariation(`seed:${key}`, unitsPerEm, pivot);
      const feet = [0, 100, 200, 300, 400, 500, 600].map(
        (x) => vary({ x, y: 0 }).y,
      );
      expect(Math.max(...feet.map(Math.abs))).toBeLessThanOrEqual(limit);
    }
  });
});
