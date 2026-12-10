import type { Point } from '../../compiler/compilation.types.js';
import type { PenDynamics } from '../production.types.js';

/**
 * A plotter presses the pen with one force and plunges it straight down at
 * the start of a stroke and straight up at its end: every stroke ends in an
 * ink dot and every line is the same width. A hand presses harder on
 * strokes going down the sheet, lighter on the joins going up, and puts the
 * pen down and lifts it while already moving.
 *
 * `penStroke` turns one stroke into the pen's 3D path:
 * - the pen comes down to `touchPositionMm` above the first point (the only
 *   straight plunge, short and above the paper);
 * - over the first `rampMm` of the stroke it sinks to the pressure depth,
 *   over the last `rampMm` it rises back to the touch height, so it lands
 *   and leaves while moving;
 * - in between the depth follows the stroke direction: `downPositionMm` on
 *   strokes going down the sheet, `lightPositionMm` going up, the mean of
 *   the two sideways, changing smoothly from point to point.
 *
 * A dot (a stroke shorter than `DOT_MAX_MM`: a full stop, the dot of «i»)
 * is pressed at full depth from its first point to its last. Landing and
 * lifting on the move would keep the pen at the touch height over its
 * whole length: the ball hardly turns and leaves no ink.
 *
 * Points are only ever added on the stroke's own segments (where a ramp
 * ends), so the line on the paper is exactly the stroke.
 */

export interface PenPoint extends Point {
  zMm: number;
  /** True for a point the ramp added on a segment of the stroke. */
  inserted: boolean;
}

/** Share of a segment's length that must go down/up to count as such. */
const DIRECTION_SHARE = 0.3;
/** Weight of the previous depth when the pressure changes (0..1). */
const PRESSURE_INERTIA = 0.5;
/** A stroke shorter than this (mm) is a dot. */
export const DOT_MAX_MM = 1;
/** A ramp takes at most this share of the stroke at each end. */
const RAMP_SHARE = 1 / 3;
const EPSILON_MM = 1e-6;

export function penStroke(
  points: readonly Point[],
  dynamics: PenDynamics,
  downPositionMm: number,
  /** `axisDirections.y`: +1 when machine Y grows down the sheet. */
  sheetDownSign: 1 | -1,
): PenPoint[] {
  if (points.length < 2) throw new Error('INVALID_TOOLPATH_STATE');
  const lengths: number[] = [0];
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    lengths.push(
      lengths[index - 1]! + Math.hypot(b.xMm - a.xMm, b.yMm - a.yMm),
    );
  }
  const total = lengths.at(-1)!;
  if (total < DOT_MAX_MM)
    return points.map((point) => ({
      xMm: point.xMm,
      yMm: point.yMm,
      zMm: downPositionMm,
      inserted: false,
    }));
  const ramp = Math.min(dynamics.rampMm, total * RAMP_SHARE);

  // 1. the stroke with points added where the ramps end
  const path: Array<Point & { at: number; inserted: boolean }> = [
    { ...points[0]!, at: 0, inserted: false },
  ];
  const cuts = ramp > EPSILON_MM ? [ramp, total - ramp] : [];
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const from = lengths[index - 1]!;
    const to = lengths[index]!;
    for (const cut of cuts) {
      if (cut > from + EPSILON_MM && cut < to - EPSILON_MM) {
        const t = (cut - from) / (to - from);
        path.push({
          xMm: a.xMm + (b.xMm - a.xMm) * t,
          yMm: a.yMm + (b.yMm - a.yMm) * t,
          at: cut,
          inserted: true,
        });
      }
    }
    path.push({ ...b, at: to, inserted: false });
  }

  // 2. pressure from the direction of the segment that ends at a point
  const middle = (downPositionMm + dynamics.lightPositionMm) / 2;
  let previous = middle;
  const result: PenPoint[] = [];
  for (const [index, point] of path.entries()) {
    let depth = previous;
    if (index > 0) {
      const before = path[index - 1]!;
      const dx = point.xMm - before.xMm;
      const dy = (point.yMm - before.yMm) * sheetDownSign;
      const length = Math.hypot(dx, dy);
      if (length > EPSILON_MM) {
        const target =
          dy / length > DIRECTION_SHARE
            ? downPositionMm
            : dy / length < -DIRECTION_SHARE
              ? dynamics.lightPositionMm
              : middle;
        depth = PRESSURE_INERTIA * previous + (1 - PRESSURE_INERTIA) * target;
      }
    }
    previous = depth;
    // 3. landing and lifting on the move
    const share =
      ramp <= EPSILON_MM
        ? 1
        : Math.min(1, point.at / ramp, (total - point.at) / ramp);
    const zMm =
      dynamics.touchPositionMm + (depth - dynamics.touchPositionMm) * share;
    result.push({
      xMm: point.xMm,
      yMm: point.yMm,
      zMm,
      inserted: point.inserted,
    });
  }
  return result;
}

/** Whether `value` lies between `a` and `b` (inclusive, either order). */
export function between(value: number, a: number, b: number): boolean {
  return value >= Math.min(a, b) && value <= Math.max(a, b);
}
