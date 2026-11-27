import type { Point } from '../../compiler/compilation.types.js';

/**
 * A hand speeds up on long straight strokes and slows down in tight loops
 * and sharp turns; a plotter at one feed draws every curve at the same pace,
 * and the ink shows it. `strokeFeeds` gives the feed of each draw segment
 * of a stroke (segment i runs from point i − 1 to point i; index 0 is
 * unused) from the turn at its ends and the radius of the curve there.
 */

/** A turn sharper than this (radians) is a corner. */
const CORNER_TURN = Math.PI / 3;
/** Curves tighter than this radius (mm) are loops. */
const TIGHT_RADIUS_MM = 1;
/** Curves up to this radius (mm) are bends. */
const BEND_RADIUS_MM = 3;
/** A segment at least this long (mm) on a straight run is a long stroke. */
const LONG_SEGMENT_MM = 1.5;

export const CORNER_SPEED = 0.7;
export const LOOP_SPEED = 0.75;
export const BEND_SPEED = 0.9;
export const STRAIGHT_SPEED = 1.15;
/** Weight of the previous speed when speeding up (slowing down is at once). */
const SPEED_INERTIA = 0.5;
/** Feeds are written in steps of this (mm/min): fewer distinct F words. */
export const FEED_STEP_MM_PER_MINUTE = 25;

function turn(a: Point, b: Point, c: Point): number {
  const ux = b.xMm - a.xMm;
  const uy = b.yMm - a.yMm;
  const vx = c.xMm - b.xMm;
  const vy = c.yMm - b.yMm;
  const lu = Math.hypot(ux, uy);
  const lv = Math.hypot(vx, vy);
  if (lu === 0 || lv === 0) return 0;
  const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)));
  return Math.acos(cos);
}

/** Speed share of the curve at point `index` (between two segments). */
function cornerSpeed(points: readonly Point[], index: number): number {
  if (index <= 0 || index >= points.length - 1) return 1;
  const a = points[index - 1]!;
  const b = points[index]!;
  const c = points[index + 1]!;
  const angle = turn(a, b, c);
  if (angle > CORNER_TURN) return CORNER_SPEED;
  if (angle < 1e-6) return 1;
  const span =
    (Math.hypot(b.xMm - a.xMm, b.yMm - a.yMm) +
      Math.hypot(c.xMm - b.xMm, c.yMm - b.yMm)) /
    2;
  const radius = span / angle;
  if (radius < TIGHT_RADIUS_MM) return LOOP_SPEED;
  if (radius < BEND_RADIUS_MM) return BEND_SPEED;
  return 1;
}

export function strokeFeeds(
  points: readonly Point[],
  baseMmPerMinute: number,
  minMmPerMinute: number,
  maxMmPerMinute: number,
): number[] {
  const feeds = [0];
  let previous = 1;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    // the slower of the two ends of the segment
    let target = Math.min(
      cornerSpeed(points, index - 1),
      cornerSpeed(points, index),
    );
    if (
      target === 1 &&
      Math.hypot(b.xMm - a.xMm, b.yMm - a.yMm) >= LONG_SEGMENT_MM
    )
      target = STRAIGHT_SPEED;
    const speed =
      target < previous
        ? target
        : SPEED_INERTIA * previous + (1 - SPEED_INERTIA) * target;
    previous = speed;
    const feed =
      Math.round((baseMmPerMinute * speed) / FEED_STEP_MM_PER_MINUTE) *
      FEED_STEP_MM_PER_MINUTE;
    feeds.push(Math.min(maxMmPerMinute, Math.max(minMmPerMinute, feed)));
  }
  return feeds;
}
