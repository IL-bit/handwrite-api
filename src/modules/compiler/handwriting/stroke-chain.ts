import type { HandwritingStroke } from '../compilation.types.js';

/**
 * A traced letter comes in pieces: the tracer breaks the line at every
 * crossing and junction, so «т» is five strokes and «a» three. A plotter
 * lifts and lands the pen for each piece — slow, and every landing leaves
 * its own uneven start, which reads as a shaking hand. A hand writes the
 * letter in one or two movements.
 *
 * Pieces whose ends meet are chained into one stroke. Where several ends
 * meet (a junction), the pair that continues most smoothly is joined
 * first; a hand turning back on itself (the top of «n») is a cusp it also
 * writes without lifting, so it is allowed, only chosen last.
 */

type FontPoint = { x: number; y: number };

/** Ends closer than this share of the em are one point of the line. */
export const CHAIN_GAP_EM = 0.02;

const cache = new WeakMap<readonly HandwritingStroke[], HandwritingStroke[]>();

/** Unit direction leaving the stroke at its start or end. */
function outward(points: readonly FontPoint[], atStart: boolean): FontPoint {
  const end = atStart ? points[0]! : points[points.length - 1]!;
  // a little way in, so a tiny last segment does not decide the direction
  let inner = end;
  const order = atStart ? points : [...points].reverse();
  for (const point of order) {
    inner = point;
    if (Math.hypot(point.x - end.x, point.y - end.y) > 0) break;
  }
  for (const point of order.slice(1, 4)) inner = point;
  const dx = end.x - inner.x;
  const dy = end.y - inner.y;
  const length = Math.hypot(dx, dy);
  return length === 0 ? { x: 0, y: 0 } : { x: dx / length, y: dy / length };
}

export function chainStrokes(
  strokes: readonly HandwritingStroke[],
  unitsPerEm: number,
): HandwritingStroke[] {
  const cached = cache.get(strokes);
  if (cached !== undefined) return cached;
  const gap = CHAIN_GAP_EM * unitsPerEm;
  const closed = strokes.filter((stroke) => stroke.closed);
  let open = strokes
    .filter((stroke) => !stroke.closed && stroke.points.length > 0)
    .map((stroke) => [...stroke.points]);
  for (;;) {
    let best:
      | { a: number; aStart: boolean; b: number; bStart: boolean; cost: number }
      | undefined;
    for (let a = 0; a < open.length; a += 1)
      for (let b = a + 1; b < open.length; b += 1)
        for (const aStart of [true, false])
          for (const bStart of [true, false]) {
            const pa = aStart ? open[a]![0]! : open[a]![open[a]!.length - 1]!;
            const pb = bStart ? open[b]![0]! : open[b]![open[b]!.length - 1]!;
            const distance = Math.hypot(pa.x - pb.x, pa.y - pb.y);
            if (distance > gap) continue;
            const da = outward(open[a]!, aStart);
            const db = outward(open[b]!, bStart);
            // 0: one continues the other; 2: the pen turns right back
            const cost = 1 + da.x * db.x + da.y * db.y + distance / gap / 10;
            if (best === undefined || cost < best.cost)
              best = { a, aStart, b, bStart, cost };
          }
    if (best === undefined) break;
    const first = best.aStart ? [...open[best.a]!].reverse() : open[best.a]!;
    const second = best.bStart ? open[best.b]! : [...open[best.b]!].reverse();
    const last = first[first.length - 1]!;
    const next = second[0]!;
    const joined =
      Math.hypot(last.x - next.x, last.y - next.y) < gap / 4
        ? [...first, ...second.slice(1)]
        : [...first, ...second];
    open = open.filter((_, index) => index !== best.a && index !== best.b);
    open.push(joined);
  }
  const result: HandwritingStroke[] = [
    ...closed,
    ...open.map((points) => ({ closed: false, points })),
  ];
  cache.set(strokes, result);
  return result;
}
