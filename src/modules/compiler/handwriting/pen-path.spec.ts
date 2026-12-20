import { penPath } from './pen-path.js';

const line = (...points: [number, number][]) => ({
  closed: false,
  points: points.map(([xMm, yMm]) => ({ xMm, yMm })),
});
const options = { snapMm: 0.1, maxRetraceMm: 5 };

describe('penPath', () => {
  it('writes «и» in one movement: back up the stem it has just written', () => {
    // stem 1, the stroke up to stem 2, stem 2 down: traced as three pieces
    const strokes = [
      line([0, 0], [0, 3]),
      line([0, 3], [2, 0]),
      line([2, 0], [2, 3]),
    ];
    const result = penPath(
      strokes,
      { xMm: 0, yMm: 0 },
      { xMm: 2, yMm: 3 },
      options,
    )!;
    expect(result.apart).toEqual([]);
    expect(result.path[0]).toEqual({ xMm: 0, yMm: 0 });
    expect(result.path.at(-1)).toEqual({ xMm: 2, yMm: 3 });
    expect(result.retraceMm).toBe(0);
  });

  it('goes up and down a stem standing off a stroke (a spur)', () => {
    // a base stroke with a stem rising from its middle
    const strokes = [line([0, 3], [4, 3]), line([2, 3], [2, 0])];
    const result = penPath(
      strokes,
      { xMm: 0, yMm: 3 },
      { xMm: 4, yMm: 3 },
      options,
    )!;
    expect(result.retraceMm).toBeCloseTo(3);
    const ys = result.path.map((point) => point.yMm);
    expect(Math.min(...ys)).toBe(0);
    expect(result.path.at(-1)).toEqual({ xMm: 4, yMm: 3 });
  });

  it('enters a loop where the join meets it', () => {
    const ring = {
      closed: true,
      points: [
        { xMm: 1, yMm: 0 },
        { xMm: 2, yMm: 1 },
        { xMm: 1, yMm: 2 },
        { xMm: 0, yMm: 1 },
        { xMm: 1, yMm: 0 },
      ],
    };
    const result = penPath([ring], { xMm: 2, yMm: 1 }, null, options)!;
    expect(result.path[0]).toEqual({ xMm: 2, yMm: 1 });
    expect(result.path.at(-1)).toEqual({ xMm: 2, yMm: 1 });
    expect(result.path).toHaveLength(5);
  });

  it('leaves the dots of «ё» apart', () => {
    const strokes = [line([0, 3], [2, 3]), line([0.5, 0], [0.6, 0])];
    const result = penPath(
      strokes,
      { xMm: 0, yMm: 3 },
      { xMm: 2, yMm: 3 },
      options,
    )!;
    expect(result.apart).toHaveLength(1);
    expect(result.path).toHaveLength(2);
  });

  it('gives up when staying down would retrace too much', () => {
    const strokes = [line([0, 3], [4, 3]), line([2, 3], [2, 0])];
    expect(
      penPath(
        strokes,
        { xMm: 0, yMm: 3 },
        { xMm: 4, yMm: 3 },
        {
          snapMm: 0.1,
          maxRetraceMm: 1,
        },
      ),
    ).toBeNull();
  });
});
