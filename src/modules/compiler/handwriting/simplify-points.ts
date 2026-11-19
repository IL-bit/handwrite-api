import type { Point } from '../compilation.types.js';

/**
 * Glyph strokes are simplified to this deviation (mm): far below the pen's
 * width, but a handwriting template samples its curves every ~0.2 mm, which
 * alone made a 12-page A5 order's toolpath tens of megabytes.
 */
export const GLYPH_SIMPLIFY_MM = 0.01;

/**
 * Ramer–Douglas–Peucker: drops points closer than `epsilonMm` to the line
 * through their neighbours. The first and last points are always kept, so a
 * stroke keeps its ends (and a closed stroke stays closed).
 */
export function simplifyPoints(points: Point[], epsilonMm: number): Point[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    const a = points[first]!;
    const b = points[last]!;
    const dx = b.xMm - a.xMm;
    const dy = b.yMm - a.yMm;
    const length = Math.hypot(dx, dy);
    let worst = -1;
    let worstDistance = 0;
    for (let index = first + 1; index < last; index += 1) {
      const p = points[index]!;
      const distance =
        length === 0
          ? Math.hypot(p.xMm - a.xMm, p.yMm - a.yMm)
          : Math.abs(dy * p.xMm - dx * p.yMm + b.xMm * a.yMm - b.yMm * a.xMm) /
            length;
      if (distance > worstDistance) {
        worstDistance = distance;
        worst = index;
      }
    }
    if (worst !== -1 && worstDistance > epsilonMm) {
      keep[worst] = 1;
      stack.push([first, worst], [worst, last]);
    }
  }
  return points.filter((_point, index) => keep[index] === 1);
}
