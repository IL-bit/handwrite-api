import type { HandwritingGlyphVariant } from '../compilation.types.js';
import {
  blendPartners,
  blendVariants,
  fatigue,
  isTracedHand,
  HAND_VARIATION,
  letterContext,
  varyLoops,
  WORD_RISE_SPREAD,
} from './letter-variety.js';
import {
  LIFT_GAP_MIN_MM,
  LIFT_GAP_SHARE,
  LIFT_JOIN_MIN_MM,
  clampOnSheet,
  edgeNudge,
  liftedJoin,
} from './handwriting-engine.js';
import {
  BASELINE_RIPPLE_MM,
  BASELINE_SWELL_MM,
  LINE_TILT,
  letterVariation,
  lineDriftMm,
  penLifted,
  smoothNoise,
} from './natural-variation.js';

const stem = (x: number, top = 200): HandwritingGlyphVariant['strokes'][0] => ({
  closed: false,
  points: [
    { x, y: top },
    { x, y: 700 },
  ],
});

const ring = (cx: number, r: number): HandwritingGlyphVariant['strokes'][0] => {
  const points = Array.from({ length: 12 }, (_, index) => ({
    x: cx + r * Math.cos((index / 12) * 2 * Math.PI),
    y: 500 + r * Math.sin((index / 12) * 2 * Math.PI),
  }));
  return { closed: true, points: [...points, points[0]!] };
};

describe('letter variety', () => {
  it('blends two samples stroke by stroke, whatever their direction', () => {
    const a: HandwritingGlyphVariant = { id: 'default', strokes: [stem(100)] };
    const b: HandwritingGlyphVariant = {
      id: 'default-2',
      strokes: [{ closed: false, points: [...stem(140).points].reverse() }],
    };
    const blend = blendVariants(a, b, 0.5, 1000)!;
    const xs = blend.strokes[0]!.points.map((point) => point.x);
    for (const x of xs) expect(x).toBeCloseTo(120, 6);
    // the start stays at the top: b was matched the other way round
    expect(blend.strokes[0]!.points[0]!.y).toBeCloseTo(200, 6);
  });

  it('blends loops from any start point and the anchors of joined forms', () => {
    const a: HandwritingGlyphVariant = {
      id: 'cursive',
      strokes: [ring(400, 100)],
      cursive: {
        form: 'free',
        entry: { x: 250, y: 600 },
        exit: { x: 550, y: 450 },
      },
    };
    const shifted = ring(400, 140);
    const b: HandwritingGlyphVariant = {
      id: 'cursive-2',
      strokes: [
        {
          closed: true,
          points: [
            ...shifted.points.slice(5, -1),
            ...shifted.points.slice(0, 6),
          ],
        },
      ],
      cursive: {
        form: 'free',
        entry: { x: 230, y: 600 },
        exit: { x: 570, y: 450 },
      },
    };
    const blend = blendVariants(a, b, 0.5, 1000)!;
    for (const point of blend.strokes[0]!.points)
      expect(Math.hypot(point.x - 400, point.y - 500)).toBeGreaterThan(110);
    expect(blend.cursive).toEqual({
      form: 'free',
      entry: { x: 240, y: 600 },
      exit: { x: 560, y: 450 },
    });
  });

  it('does not blend samples that cannot be matched', () => {
    const one: HandwritingGlyphVariant = { id: 'a', strokes: [stem(100)] };
    const two: HandwritingGlyphVariant = {
      id: 'b',
      strokes: [stem(100), stem(300)],
    };
    const far: HandwritingGlyphVariant = { id: 'c', strokes: [stem(900)] };
    const loop: HandwritingGlyphVariant = { id: 'd', strokes: [ring(100, 50)] };
    expect(blendVariants(one, two, 0.5, 1000)).toBeUndefined();
    expect(blendVariants(one, far, 0.5, 1000)).toBeUndefined();
    expect(blendVariants(one, loop, 0.5, 1000)).toBeUndefined();
    const cursive: HandwritingGlyphVariant = {
      id: 'cursive',
      strokes: [stem(100)],
      cursive: { form: 'free' },
    };
    expect(blendPartners(one, [one, two, cursive])).toEqual([two]);
  });

  it('grows and reshapes loops, leaves open strokes', () => {
    const strokes = [stem(100), ring(400, 100)];
    const varied = varyLoops(strokes, 'key', 1);
    expect(varied[0]).toBe(strokes[0]);
    expect(varied[1]).not.toEqual(strokes[1]);
    const radius = (point: { x: number; y: number }) =>
      Math.hypot(point.x - 400, point.y - 500);
    for (const point of varied[1]!.points) {
      expect(radius(point)).toBeGreaterThan(100 * 0.85);
      expect(radius(point)).toBeLessThan(100 * 1.15);
    }
  });

  it('tires the hand over the pages and loosens the end of long words', () => {
    expect(fatigue(1, 0)).toBe(0);
    expect(fatigue(1, 1)).toBeGreaterThan(0);
    expect(fatigue(5, 0.5)).toBeGreaterThan(fatigue(2, 0.5));
    expect(fatigue(100, 1)).toBeLessThanOrEqual(1);
    const fresh = letterContext(0, { index: 3, length: 7 });
    const tired = letterContext(0.8, { index: 3, length: 7 });
    expect(tired.amount).toBeGreaterThan(fresh.amount);
    expect(tired.shearBias).toBeGreaterThan(0);
    const start = letterContext(0, { index: 0, length: 7 });
    const end = letterContext(0, { index: 6, length: 7 });
    expect(start.amount).toBeLessThan(fresh.amount);
    expect(end.amount).toBeGreaterThan(fresh.amount);
    expect(end.scaleBias).toBeLessThan(0);
    // a short word has no loose end
    expect(letterContext(0, { index: 2, length: 3 }).amount).toBe(
      HAND_VARIATION,
    );
  });

  it('tells a traced hand from an outline font', () => {
    expect(
      isTracedHand([{ variants: [{ id: 'a', strokes: [stem(1), stem(2)] }] }]),
    ).toBe(true);
    expect(
      isTracedHand([{ variants: [{ id: 'a', strokes: [ring(1, 5)] }] }]),
    ).toBe(false);
  });

  it('floats the baseline smoothly within half a millimetre', () => {
    let previous = lineDriftMm('seed', 1, 40, 0, 7);
    let largest = 0;
    for (let x = 0.5; x <= 190; x += 0.5) {
      const drift = lineDriftMm('seed', 1, 40, x, 7);
      // no jumps: a smooth line
      expect(Math.abs(drift - previous)).toBeLessThan(0.05);
      previous = drift;
      largest = Math.max(largest, Math.abs(drift));
    }
    expect(largest).toBeGreaterThan(0.05);
    expect(largest).toBeLessThanOrEqual(
      BASELINE_SWELL_MM + BASELINE_RIPPLE_MM + LINE_TILT * 190,
    );
    for (let t = 0; t < 20; t += 0.1) {
      expect(Math.abs(smoothNoise('k', t))).toBeLessThanOrEqual(1);
    }
  });

  it('lifts the pen in about one join of eight in long words', () => {
    const ids = Array.from({ length: 4000 }, (_, index) => `glyph:${index}`);
    const share = (length: number) =>
      ids.filter((id) => penLifted('seed', id, length)).length / ids.length;
    expect(share(8)).toBeGreaterThan(0.1);
    expect(share(8)).toBeLessThan(0.16);
    expect(share(3)).toBeGreaterThan(0.01);
    expect(share(3)).toBeLessThan(0.05);
  });
});

describe('a lifted join', () => {
  const join = [
    { xMm: 0, yMm: 0 },
    { xMm: 1, yMm: 0 },
    { xMm: 2, yMm: 0 },
    { xMm: 3, yMm: 0 },
  ];

  it('leaves out the start of the join and keeps its end on the letter', () => {
    const lifted = liftedJoin(join);
    expect(lifted[0]!.xMm).toBeCloseTo(
      Math.max(LIFT_GAP_MIN_MM, LIFT_GAP_SHARE * 3),
    );
    expect(lifted.at(-1)).toEqual({ xMm: 3, yMm: 0 });
  });

  it('is left out whole when little of it would stay', () => {
    expect(
      liftedJoin([
        { xMm: 0, yMm: 0 },
        { xMm: LIFT_GAP_MIN_MM + LIFT_JOIN_MIN_MM / 2, yMm: 0 },
      ]),
    ).toEqual([]);
  });
});

describe('a join at the edge of the sheet', () => {
  it('is drawn along the edge', () => {
    const bounds = { minX: 30, minY: 20, maxX: 195, maxY: 277 };
    expect(clampOnSheet(bounds)({ xMm: 195.6, yMm: 19 })).toEqual({
      xMm: 195,
      yMm: 20,
    });
    expect(clampOnSheet(bounds)({ xMm: 100, yMm: 100 })).toEqual({
      xMm: 100,
      yMm: 100,
    });
  });
});

describe('a word on its line', () => {
  it('sits a little higher or lower, the same for all its letters', () => {
    const rises = Array.from(
      { length: 40 },
      (_, index) =>
        letterContext(0, { index: 1, length: 4 }, `word-${index}`).riseBias ??
        0,
    );
    expect(Math.max(...rises)).toBeGreaterThan(WORD_RISE_SPREAD / 2);
    expect(Math.min(...rises)).toBeLessThan(-WORD_RISE_SPREAD / 2);
    for (const rise of rises)
      expect(Math.abs(rise)).toBeLessThanOrEqual(WORD_RISE_SPREAD);
    // every letter of one word gets the same rise
    expect(letterContext(0, { index: 0, length: 4 }, 'w').riseBias).toBe(
      letterContext(0, { index: 3, length: 4 }, 'w').riseBias,
    );
    // and the letter moves with it
    const up = letterVariation(
      'k',
      1000,
      { x: 0, y: 0 },
      {
        amount: 0,
        scaleBias: 0,
        shearBias: 0,
        riseBias: -0.02,
      },
    )({ x: 0, y: 0 });
    expect(up.y).toBeCloseTo(-20, 6);
  });
});

describe('a letter at the edge of the sheet', () => {
  const bounds = { minX: 30, minY: 20, maxX: 195, maxY: 277 };
  it('moves back inside when it sticks out a little', () => {
    expect(
      edgeNudge(
        [
          { xMm: 29.4, yMm: 100 },
          { xMm: 33, yMm: 103 },
        ],
        bounds,
      ),
    ).toEqual({ xMm: expect.closeTo(0.6, 6), yMm: 0 });
    expect(edgeNudge([{ xMm: 195.5, yMm: 277.2 }], bounds)).toEqual({
      xMm: expect.closeTo(-0.5, 6),
      yMm: expect.closeTo(-0.2, 6),
    });
  });
  it('stays where it is inside the sheet or far past it', () => {
    expect(edgeNudge([{ xMm: 40, yMm: 100 }], bounds)).toEqual({
      xMm: 0,
      yMm: 0,
    });
    expect(edgeNudge([{ xMm: 20, yMm: 100 }], bounds)).toEqual({
      xMm: 0,
      yMm: 0,
    });
  });
});
