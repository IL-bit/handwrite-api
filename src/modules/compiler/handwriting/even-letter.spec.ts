import { evenLetter, EVEN_BODY_SHARE } from './cursive.js';

const body = { top: 600, baseline: 700 };
const tops = (variant: { strokes: { points: { y: number }[] }[] }) =>
  Math.min(...variant.strokes.flatMap((s) => s.points.map((p) => p.y)));

describe('evenLetter', () => {
  it('brings a tall letter most of the way to the common height', () => {
    // «и» written a fifth taller than the others, with a join on each side
    const tall = {
      id: 'cursive',
      strokes: [
        {
          closed: false,
          points: [
            { x: 100, y: 700 },
            { x: 120, y: 580 },
            { x: 150, y: 700 },
            { x: 170, y: 580 },
            { x: 200, y: 700 },
          ],
        },
      ],
      cursive: { entry: { x: 100, y: 700 }, exit: { x: 200, y: 700 } },
    };
    const even = evenLetter(tall, body);
    const k = 1 + EVEN_BODY_SHARE * (100 / 120 - 1);
    expect(tops(even)).toBeCloseTo(700 - 120 * k, 6);
    // it stands on the same line, and its joins move with it
    expect(even.strokes[0]!.points[0]!.y).toBeCloseTo(700, 6);
    expect(even.cursive.exit.x).toBeCloseTo(150 + 50 * k, 6);
    // x and y scale alike: the lean stays
    expect(even.strokes[0]!.points[1]!.x).toBeCloseTo(150 - 30 * k, 6);
  });

  it('leaves a letter with an ascender, and marks, out of it', () => {
    const b = {
      id: 'cursive',
      strokes: [
        {
          closed: false,
          points: [
            { x: 100, y: 700 },
            { x: 130, y: 480 },
          ],
        },
      ],
    };
    expect(evenLetter(b, body)).toBe(b);
    // «ё»: its dots stand over the body and do not make it taller
    const yo = {
      id: 'cursive',
      strokes: [
        {
          closed: false,
          points: [
            { x: 100, y: 700 },
            { x: 130, y: 600 },
          ],
        },
        {
          closed: false,
          points: [
            { x: 120, y: 540 },
            { x: 121, y: 541 },
          ],
        },
      ],
    };
    expect(evenLetter(yo, body).strokes[1]!.points[0]!.y).toBeCloseTo(540, 6);
  });
});
