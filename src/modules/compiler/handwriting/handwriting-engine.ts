import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import type {
  CursiveAnchors,
  HandwritingAsset,
  HandwritingGlyph,
  HandwritingStroke,
  LayoutPage,
  PageLayout,
  Point,
  Polyline,
  StrokeGroup,
} from '../compilation.types.js';
import {
  CONNECTOR_MIN_GAP_MM,
  connectorPoints,
  evenLetter,
  joinsFromAbove,
  letterBody,
  writtenForm,
  printVariants,
} from './cursive.js';
import {
  ANCHOR_REACH_EM,
  anchorDirection,
  cutLeadIn,
  LEAD_IN_CUT_EM,
  letterVariation,
  lineDriftMm,
  lineShiftMm,
  penLifted,
  PRINT_BOUNCE_EM,
  PRINT_GAP_SPREAD_EM,
  shiftStrokes,
  SINGLE_SAMPLE_SHAPE_BOOST,
  smoothTrace,
  spread,
} from './natural-variation.js';
import {
  BLEND_MAX_SHARE,
  BLEND_MIN_SHARE,
  blendPartners,
  blendVariants,
  fatigue,
  isTracedHand,
  letterContext,
  varyLoops,
} from './letter-variety.js';
import { GLYPH_SIMPLIFY_MM, simplifyPoints } from './simplify-points.js';
import { printBody, punctuationShift } from './punctuation.js';
import { chainStrokes } from './stroke-chain.js';
import { penPath } from './pen-path.js';
import { evenScripts } from './script-height.js';
import { clearLineTails } from './line-clearance.js';

type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

function inside(points: readonly Point[], bounds: Bounds): boolean {
  return points.every(
    (point) =>
      point.xMm >= bounds.minX &&
      point.xMm <= bounds.maxX &&
      point.yMm >= bounds.minY &&
      point.yMm <= bounds.maxY,
  );
}

/** Least gap between the ink of two joined letters (em). */
export const LETTER_GAP_EM = 0.015;
/** Least gap between the ink of two print letters of a word (em). */
export const PRINT_LETTER_GAP_EM = 0.035;
/** How far past the printable area (mm) a letter line is pulled back onto it. */
export const EDGE_SNAP_MM = 0.5;
/** Farthest a letter is moved back onto the sheet (mm); past it is an error. */
export const EDGE_NUDGE_MAX_MM = 3;

/** The shift that brings points that stick out a little back inside `bounds`. */
export function edgeNudge(
  points: readonly Point[],
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
): Point {
  if (points.length === 0) return { xMm: 0, yMm: 0 };
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.xMm);
    maxX = Math.max(maxX, point.xMm);
    minY = Math.min(minY, point.yMm);
    maxY = Math.max(maxY, point.yMm);
  }
  const along = (low: number, high: number, from: number, to: number) => {
    // wider than the room: left as it is, the bounds check reports it
    if (high - low > to - from) return 0;
    const shift = low < from ? from - low : high > to ? to - high : 0;
    return Math.abs(shift) <= EDGE_NUDGE_MAX_MM ? shift : 0;
  };
  return {
    xMm: along(minX, maxX, bounds.minX, bounds.maxX),
    yMm: along(minY, maxY, bounds.minY, bounds.maxY),
  };
}

/**
 * Pulls a point that lies no more than `EDGE_SNAP_MM` past `bounds` back
 * onto the edge; a point further out is left for the bounds check.
 */
export function snapOnSheet(bounds: Bounds): (point: Point) => Point {
  return (point) =>
    point.xMm < bounds.minX - EDGE_SNAP_MM ||
    point.xMm > bounds.maxX + EDGE_SNAP_MM ||
    point.yMm < bounds.minY - EDGE_SNAP_MM ||
    point.yMm > bounds.maxY + EDGE_SNAP_MM
      ? point
      : {
          xMm: Math.min(bounds.maxX, Math.max(bounds.minX, point.xMm)),
          yMm: Math.min(bounds.maxY, Math.max(bounds.minY, point.yMm)),
        };
}

/**
 * A join runs between the ink of two letters that are already on the
 * sheet; where its curve (or the end of a tail moved with its letter)
 * still reaches past the edge, it is drawn along the edge.
 */
export function clampOnSheet(bounds: Bounds): (point: Point) => Point {
  return (point) => ({
    xMm: Math.min(bounds.maxX, Math.max(bounds.minX, point.xMm)),
    yMm: Math.min(bounds.maxY, Math.max(bounds.minY, point.yMm)),
  });
}

/** Share of a join left out where the pen is lifted inside a word ... */
export const LIFT_GAP_SHARE = 0.4;
/** ... but never less than this, so the gap shows under the pen (mm). */
export const LIFT_GAP_MIN_MM = 1;
/** Ends of a letter's pieces closer than this are one point (em). */
export const PEN_PATH_SNAP_EM = 0.03;
/** Most of a letter written twice so the pen stays down (em). */
export const PEN_PATH_MAX_RETRACE_EM = 1;
/** A lifted join shorter than this after the gap is left out whole (mm). */
export const LIFT_JOIN_MIN_MM = 0.3;

/**
 * The join after a pen lift: its start is left out, so the letters stay
 * where they were laid out (no wide gap inside the word) but the line
 * breaks as it does where a hand lifts the pen. Empty when little is left.
 */
export function liftedJoin(points: readonly Point[]): Point[] {
  const lengths = [0];
  for (let index = 1; index < points.length; index += 1)
    lengths.push(
      lengths[index - 1]! +
        Math.hypot(
          points[index]!.xMm - points[index - 1]!.xMm,
          points[index]!.yMm - points[index - 1]!.yMm,
        ),
    );
  const total = lengths.at(-1) ?? 0;
  const gap = Math.max(LIFT_GAP_MIN_MM, LIFT_GAP_SHARE * total);
  if (total - gap < LIFT_JOIN_MIN_MM) return [];
  const at = lengths.findIndex((length) => length > gap);
  const before = points[at - 1]!;
  const after = points[at]!;
  const share = (gap - lengths[at - 1]!) / (lengths[at]! - lengths[at - 1]!);
  return [
    {
      xMm: before.xMm + (after.xMm - before.xMm) * share,
      yMm: before.yMm + (after.yMm - before.yMm) * share,
    },
    ...points.slice(at),
  ];
}
/** Height of a band in which two neighbouring letters are kept apart (em). */
export const LETTER_BAND_EM = 0.05;
/** A join never runs further back (left) than this (em): the pen is lifted. */
export const PEN_BACKTRACK_EM = 0.1;
/** A mark (dot, breve) is no longer than this share of the em ... */
export const MARK_MAX_LENGTH_EM = 0.35;
/** A line whose ends are closer than this share of its size is a loop. */
export const LOOP_CLOSE_SHARE = 0.2;

/**
 * Where a joined loop («о») is entered. The client starts an «о» written
 * alone at its top right; a join from the tail before it would run
 * straight through the loop, which then reads as «а». A hand takes the
 * join up to the top of the loop and writes it on from there: the loop
 * starts at its top, in the same direction, the same shape.
 * Other lines are returned as they are, `loop: false`.
 */
interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** The box of a line whose ends meet (a loop, «о»), else null. */
function loopBox(points: readonly Point[]): Box | null {
  if (points.length < 4) return null;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const box: Box = {
    minX: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };
  for (const point of points) {
    box.minX = Math.min(box.minX, point.xMm);
    box.maxX = Math.max(box.maxX, point.xMm);
    box.minY = Math.min(box.minY, point.yMm);
    box.maxY = Math.max(box.maxY, point.yMm);
  }
  const size = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  if (
    size === 0 ||
    Math.hypot(first.xMm - last.xMm, first.yMm - last.yMm) >
      LOOP_CLOSE_SHARE * size
  )
    return null;
  return box;
}

export function enterLoop(
  points: readonly Point[],
  pen: Point,
): { points: Point[]; loop: boolean } {
  const unchanged = { points: [...points], loop: false };
  const box = loopBox(points);
  if (box === null) return unchanged;
  // the pen comes from the left: the loop stays where it was entered
  if (pen.xMm >= box.minX) return unchanged;
  // the closing point repeats the first one: the cycle is the rest
  const cycle = points.slice(0, -1);
  let best = 0;
  for (const [index, point] of cycle.entries())
    if (point.yMm < cycle[best]!.yMm) best = index;
  const rotated = [...cycle.slice(best), ...cycle.slice(0, best)];
  return { points: [...rotated, rotated[0]!], loop: true };
}

/**
 * Least gap (x-heights) between a closed loop («о») and the ink of the
 * letter after it at the loop's height: closer, the next letter's first
 * line reads as the stem of an «а».
 */
export const LOOP_GAP_X_HEIGHTS = 0.25;

/**
 * How far (mm) `current` must move right so that its ink at the height of
 * the `loop` before it stays `gapMm` right of the loop. Only for a letter
 * that starts low: one that starts high («с», «б») is joined from the top
 * of the loop as close as the client writes it; set apart, its top reads
 * as a bar («ос» as «оч»).
 */
export function loopClearMm(
  loop: readonly Point[],
  current: readonly (readonly Point[])[],
  gapMm: number,
): number {
  const box = loopBox(loop);
  if (box === null) return 0;
  const start = current[0]?.[0];
  if (start !== undefined && start.yMm <= (box.minY + box.maxY) / 2) return 0;
  let minX = Number.POSITIVE_INFINITY;
  for (const points of current)
    for (const point of points)
      if (point.yMm >= box.minY && point.yMm <= box.maxY)
        minX = Math.min(minX, point.xMm);
  return minX === Number.POSITIVE_INFINITY
    ? 0
    : Math.max(0, box.maxX + gapMm - minX);
}

/**
 * The lead-in of a letter after a closed loop starts no further left than
 * `gapMm` right of the loop: a hand does not begin it underneath the loop
 * (from there the join drops straight down the loop's side, an «а» stem).
 * Returns `points` without their start under the loop; at least two points
 * stay.
 */
export function trimUnderLoop(
  loop: readonly Point[],
  points: readonly Point[],
  gapMm: number,
): Point[] {
  const box = loopBox(loop);
  if (box === null) return [...points];
  let skip = 0;
  while (
    skip < points.length - 2 &&
    points[skip]!.xMm < box.maxX + gapMm &&
    points[skip]!.yMm > box.minY + (box.maxY - box.minY) / 2
  )
    skip += 1;
  return points.slice(skip);
}

/**
 * From the foot of a loop the pen goes straight on into the next letter's
 * upstroke: the part of its lead-in that runs lower than `foot` (along the
 * line, within `reachMm` of its start) is not written, or the join would
 * dip under the loop and back up (a tail: «о» reads «Q»). Returns
 * `points` from the first one as high as the foot; at least two stay.
 */
export function skipLowLeadIn(
  points: readonly Point[],
  foot: Point,
  reachMm: number,
): Point[] {
  const first = points[0];
  if (first === undefined) return [];
  let skip = 0;
  while (
    skip < points.length - 2 &&
    points[skip]!.yMm > foot.yMm &&
    points[skip]!.xMm - first.xMm <= reachMm
  )
    skip += 1;
  // a lead-in that never comes up to the foot within reach stays whole
  return points[skip]!.yMm > foot.yMm ? [...points] : points.slice(skip);
}

/**
 * How far (x-heights) above the x-height or below the baseline a pen line
 * may end and still be joined to the next letter: from the flag of «б»
 * or the foot of the stem of «ф» a hand lifts the pen.
 */
export const JOIN_BAND_SLACK_X_HEIGHTS = 0.35;

/** Whether `point` lies beyond the slack above the x-height or below the line. */
export function outsideJoinBand(
  point: Point,
  baselineYMm: number,
  xHeightMm: number,
): boolean {
  const slack = JOIN_BAND_SLACK_X_HEIGHTS * xHeightMm;
  return (
    point.yMm > baselineYMm + slack ||
    point.yMm < baselineYMm - xHeightMm - slack
  );
}

/**
 * Where the pen comes down again after a letter that ends away from the
 * line (the flag of «б», the top of «О», the tail of «У»): the client lifts
 * the pen there, puts it back at the bottom of the letter and writes the
 * join on from it («бумага», «объём»). The lower right of the line near
 * the line itself, so the join does not cross the letter («Оля» is not
 * «Qля»); undefined when the line never comes down to the line.
 */
export function restartPoint(
  points: readonly Point[],
  baselineYMm: number,
  xHeightMm: number,
): Point | undefined {
  let best: Point | undefined;
  for (const point of points)
    if (
      !outsideJoinBand(point, baselineYMm, xHeightMm) &&
      point.yMm >= baselineYMm - LOW_END_X_HEIGHTS * xHeightMm &&
      (best === undefined || point.xMm + point.yMm > best.xMm + best.yMm)
    )
      best = point;
  return best;
}

/**
 * A joined letter whose line starts below the line (the stem of «ф»,
 * written from its foot up) is entered from its other end, in the body of
 * the letter, as the client does in a word: the join does not dive under
 * the line to the foot of the stem first. Returns the line, reversed when
 * its start is below the band and its end inside it.
 */
export function enterFromBody(
  points: readonly Point[],
  baselineYMm: number,
  xHeightMm: number,
): Point[] {
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined) return [...points];
  return first.yMm > baselineYMm + JOIN_BAND_SLACK_X_HEIGHTS * xHeightMm &&
    !outsideJoinBand(last, baselineYMm, xHeightMm)
    ? [...points].reverse()
    : [...points];
}

/** A line ending this low (x-heights over the line) ends on the line ... */
export const LOW_END_X_HEIGHTS = 0.3;
/** ... and in this left share of its own width, it ends going back. */
export const BACK_EXIT_SHARE = 0.4;

/**
 * Whether a pen line ends going back: low, at the left of its own ink
 * (the left bowl of «ф»). A join from there runs right under the rest of
 * the letter and closes it into a new loop, so a hand lifts the pen.
 */
export function endsGoingBack(
  points: readonly Point[],
  baselineYMm: number,
  xHeightMm: number,
): boolean {
  const end = points.at(-1);
  if (end === undefined) return false;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.xMm);
    maxX = Math.max(maxX, point.xMm);
  }
  return (
    maxX - minX > (1 - BACK_EXIT_SHARE) * xHeightMm &&
    end.yMm > baselineYMm - LOW_END_X_HEIGHTS * xHeightMm &&
    end.xMm < minX + BACK_EXIT_SHARE * (maxX - minX)
  );
}

/**
 * Whether a line rises above the x-height by more than the join slack:
 * a closed line that tall («в») is a letter of its own, not a loop to be
 * entered from its top like «о».
 */
export function risesOverBand(
  points: readonly Point[],
  baselineYMm: number,
  xHeightMm: number,
): boolean {
  return points.some(
    (point) =>
      outsideJoinBand(point, baselineYMm, xHeightMm) && point.yMm < baselineYMm,
  );
}

/**
 * Least share of its own width a line must be retraced to the right
 * before the pen leaves it (see `retraceToRight`).
 */
export const RETRACE_MIN_SHARE = 0.4;

/**
 * Leaving a letter that ends inside itself on the left («в» closes its
 * bowl at the stem): the pen goes back over the end of its own line to
 * the right edge of the bowl and joins on from there, as the client
 * does («звезда»), instead of drawing a bar across the top of the bowl.
 * Returns the way back, from the end to the rightmost point it reaches
 * while it keeps going right; [] when the end is not on the left of the
 * line or the way back is short.
 */
export function retraceToRight(points: readonly Point[]): Point[] {
  const end = points.at(-1);
  if (end === undefined) return [];
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.xMm);
    maxX = Math.max(maxX, point.xMm);
  }
  const width = maxX - minX;
  if (width <= 0 || end.xMm > minX + BACK_EXIT_SHARE * width) return [];
  const back: Point[] = [end];
  let rightmost = end;
  for (let index = points.length - 2; index >= 0; index -= 1) {
    const point = points[index]!;
    // the way back ends where the line starts heading left again
    if (point.xMm < rightmost.xMm - 0.02 * width) break;
    back.push(point);
    if (point.xMm > rightmost.xMm) rightmost = point;
  }
  // back to the rightmost point, no further
  const tip = back.indexOf(rightmost);
  const way = back.slice(0, tip + 1);
  return rightmost.xMm - end.xMm < RETRACE_MIN_SHARE * width ? [] : way;
}

/** How far (x-heights) a line must turn back before a turn counts. */
export const TURN_X_HEIGHTS = 0.25;

/**
 * Index where `points`, from `from` on, turns: the highest point of a
 * climb (`up`) or the lowest of a fall (`down`) before the line goes back
 * by more than `tolerance`; undefined when it never turns back.
 */
function turnIndex(
  points: readonly Point[],
  from: number,
  direction: 'up' | 'down',
  tolerance: number,
): number | undefined {
  let best = from;
  for (let index = from + 1; index < points.length; index += 1) {
    const y = points[index]!.yMm;
    const bestY = points[best]!.yMm;
    if (direction === 'up' ? y < bestY : y > bestY) best = index;
    else if (Math.abs(y - bestY) > tolerance) return best;
  }
  return undefined;
}

/**
 * «ф» as the client writes it in a word. Their template letter goes up
 * the stem from under the line, round the right bowl, up the stem again
 * and round the left bowl, so it starts under the line and ends low at
 * its left: joined either way it reads wrong. In a word the client
 * writes the left bowl, the stem down and back up, the right bowl, and
 * goes on from the lower right of the right bowl. Returns that line;
 * undefined for a line of any other shape.
 */
export function writeStemLetter(
  points: readonly Point[],
  baselineYMm: number,
  xHeightMm: number,
): Point[] | undefined {
  const first = points[0];
  if (
    first === undefined ||
    first.yMm <= baselineYMm + JOIN_BAND_SLACK_X_HEIGHTS * xHeightMm
  )
    return undefined;
  const tolerance = TURN_X_HEIGHTS * xHeightMm;
  const top = turnIndex(points, 0, 'up', tolerance);
  const bottom =
    top === undefined ? undefined : turnIndex(points, top, 'down', tolerance);
  const again =
    bottom === undefined
      ? undefined
      : turnIndex(points, bottom, 'up', tolerance);
  if (top === undefined || bottom === undefined || again === undefined)
    return undefined;
  const right = points.slice(top, bottom + 1);
  const down = points.slice(bottom, again + 1);
  const left = points.slice(again);
  let rightmost = 0;
  for (const [index, point] of right.entries())
    if (point.xMm > right[rightmost]!.xMm) rightmost = index;
  // a bowl on each side of the stem, or it is no «ф»
  const leftXs = left.map((point) => point.xMm);
  if (
    left.length < 3 ||
    Math.max(...leftXs) - Math.min(...leftXs) < tolerance ||
    right[rightmost]!.xMm < Math.max(...leftXs) + tolerance
  )
    return undefined;
  // the client leaves the right bowl at its lower right, along the line
  let exit = rightmost;
  for (let index = rightmost; index < right.length; index += 1) {
    const point = right[index]!;
    const best = right[exit]!;
    if (point.xMm + point.yMm > best.xMm + best.yMm) exit = index;
  }
  const stem = points.slice(0, top + 1);
  return [
    // the left bowl, backwards, to the top of the stem
    ...[...left].reverse(),
    // down the stem to the foot of the right bowl
    ...[...down].reverse().slice(1),
    // up the right bowl to its top
    ...[...right].reverse().slice(1),
    // down the stem under the line and back up over itself
    ...[...stem].reverse().slice(1),
    ...stem.slice(1),
    // over the right bowl again, down its right side to its lower right,
    // on into the next letter
    ...right.slice(1, exit + 1),
  ];
}

/** How low on a loop the pen comes back down before it leaves. */
export const LOOP_LEAVE_SHARE = 0.9;

/**
 * Leaving a closed loop («о»): the client takes the pen back down the
 * right side of the loop and joins on from its lower right, along the
 * line to a letter that starts low («ом»; a stem cut from the top of the
 * loop reads «ом» as «ам»), up to one that starts high («ос», «об»).
 * Returns the way back over the loop, from its end down to its lower
 * right, or [] when the line is no loop, the next letter does not start
 * to its right, or the way back would not run down the right side.
 */
export function leaveLoop(points: readonly Point[], next: Point): Point[] {
  const box = loopBox(points);
  if (box === null) return [];
  const height = box.maxY - box.minY;
  // the client leaves a loop at its lower right whatever comes next,
  // and goes up from there to a letter that starts high («ос», «об»)
  if (next.xMm <= box.maxX - height / 2) return [];
  const low = box.minY + LOOP_LEAVE_SHARE * height;
  const middle = (box.minX + box.maxX) / 2;
  const back: Point[] = [];
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const point = points[index]!;
    // a loop written the other way would take the pen down its left side
    if (index < points.length - 1 && point.xMm < middle) return [];
    back.push(point);
    if (point.yMm >= low) break;
  }
  return back.length < 2 || back.at(-1)!.yMm < low ? [] : back;
}

/** Unit direction a line leaves its start (backwards) or end (forwards) in. */
export function lineDirection(
  points: readonly Point[],
  at: 'start' | 'end',
): Point | undefined {
  if (points.length < 2) return undefined;
  const ordered = at === 'end' ? points : [...points].reverse();
  const tip = ordered[ordered.length - 1]!;
  const inner = ordered[Math.max(0, ordered.length - 4)]!;
  const dx = at === 'end' ? tip.xMm - inner.xMm : inner.xMm - tip.xMm;
  const dy = at === 'end' ? tip.yMm - inner.yMm : inner.yMm - tip.yMm;
  const length = Math.hypot(dx, dy);
  return length === 0 ? undefined : { xMm: dx / length, yMm: dy / length };
}

/**
 * Strokes of a pen letter that are marks put on after it — the dots of
 * «ё», the breve of «й», a dot of «i»: short, not the first stroke, and
 * wholly above the lowercase letters.
 */
export function markStrokes(
  strokes: readonly HandwritingStroke[],
  asset: HandwritingAsset,
  cursive = false,
): Set<number> {
  const marks = new Set<number>();
  const body = (cursive ? letterBody(asset) : undefined) ?? printBody(asset);
  if (body === undefined) return marks;
  const top = body.top + 0.05 * asset.unitsPerEm;
  for (const [index, stroke] of strokes.entries()) {
    if (index === 0) continue;
    let length = 0;
    let lowest = Number.NEGATIVE_INFINITY;
    for (const [pointIndex, point] of stroke.points.entries()) {
      lowest = Math.max(lowest, point.y);
      const before = stroke.points[pointIndex - 1];
      if (before !== undefined)
        length += Math.hypot(point.x - before.x, point.y - before.y);
    }
    if (lowest < top && length < MARK_MAX_LENGTH_EM * asset.unitsPerEm)
      marks.add(index);
  }
  return marks;
}

/**
 * How far (mm) the `current` letter must move right so that, in every band
 * of height `bandMm` (and the bands next to it), its ink stays `gapMm` to
 * the right of the `previous` letter's ink. Lines are sampled along their
 * length, so a long straight piece counts in every band it crosses.
 */
export function inkOverlapMm(
  previous: readonly (readonly Point[])[],
  current: readonly (readonly Point[])[],
  bandMm: number,
  gapMm: number,
): number {
  if (!(bandMm > 0)) return 0;
  const step = bandMm / 2;
  const bands = (
    strokes: readonly (readonly Point[])[],
    pick: (left: number, right: number) => number,
  ) => {
    const result = new Map<number, number>();
    const add = (point: Point) => {
      const band = Math.floor(point.yMm / bandMm);
      const known = result.get(band);
      result.set(
        band,
        known === undefined ? point.xMm : pick(known, point.xMm),
      );
    };
    for (const points of strokes) {
      if (points.length === 1) add(points[0]!);
      for (let index = 1; index < points.length; index += 1) {
        const from = points[index - 1]!;
        const to = points[index]!;
        const pieces = Math.max(
          1,
          Math.ceil(Math.hypot(to.xMm - from.xMm, to.yMm - from.yMm) / step),
        );
        for (let piece = 0; piece <= pieces; piece += 1) {
          const share = piece / pieces;
          add({
            xMm: from.xMm + (to.xMm - from.xMm) * share,
            yMm: from.yMm + (to.yMm - from.yMm) * share,
          });
        }
      }
    }
    return result;
  };
  const right = bands(previous, Math.max);
  const left = bands(current, Math.min);
  let need = 0;
  for (const [band, minX] of left)
    for (const near of [band - 1, band, band + 1]) {
      const maxX = right.get(near);
      if (maxX !== undefined) need = Math.max(need, maxX + gapMm - minX);
    }
  return need;
}
/** Push of the line taken back at each space between words (em). */
export const PUSH_ABSORB_EM = 0.15;
/** The same for a hand whose word gaps are measured (em). */
export const HAND_PUSH_ABSORB_EM = 0.03;
/**
 * Least gap between words, in lowercase letter heights: taking the push
 * back must not close the space, and a leaning word must not run into the
 * next one.
 */
export const WORD_MIN_GAP_X_HEIGHTS = 0.7;
/**
 * A hand with measured words (`hand.words`) keeps its own least gap: the
 * gap only this share of its word gaps is narrower than.
 */
export const HAND_MIN_GAP_SHARE = 0.1;
/** Fewer gaps than this say too little about the hand's least gap. */
const HAND_MIN_GAP_SAMPLES = 8;

const handMinGaps = new WeakMap<HandwritingAsset, number | null>();

/** Least gap between words of the client's own hand (em), when measured. */
export function handMinWordGapEm(asset: HandwritingAsset): number | null {
  const known = handMinGaps.get(asset);
  if (known !== undefined) return known;
  const gaps = (asset.hand?.words ?? [])
    .map((word) => word.gapAfterEm)
    .filter((gap): gap is number => gap !== undefined)
    .sort((a, b) => a - b);
  const gap =
    gaps.length < HAND_MIN_GAP_SAMPLES
      ? null
      : gaps[Math.floor(gaps.length * HAND_MIN_GAP_SHARE)]!;
  handMinGaps.set(asset, gap);
  return gap;
}
/** Lowercase height when the hand has too few letters to measure (em). */
const FALLBACK_X_HEIGHT_EM = 0.3;

const MAX_ASSET_GLYPHS = 512;
const MAX_VARIANTS_PER_GLYPH = 8;
const MAX_STROKES_PER_GLYPH = 256;
const MAX_POINTS_PER_STROKE = 10_000;
const MAX_TOTAL_POINTS = 1_000_000;
const MAX_ABSOLUTE_COORDINATE = 1_000_000;

function finite(value: number): boolean {
  return Number.isFinite(value);
}

function exactKeys(candidate: object, expected: string[]): boolean {
  return (
    Object.keys(candidate).sort().join('|') === [...expected].sort().join('|')
  );
}

export function parseHandwritingAsset(value: unknown): HandwritingAsset {
  if (typeof value !== 'object' || value === null) {
    throw new CompilationError('INVALID_HANDWRITING_ASSET');
  }
  const asset = value as Partial<HandwritingAsset>;
  const keys = [
    'schemaVersion',
    'unitsPerEm',
    'ascent',
    'descent',
    'defaultAdvance',
    'glyphs',
  ];
  if (
    !exactKeys(value, asset.hand === undefined ? keys : [...keys, 'hand']) ||
    (asset.hand !== undefined && !validHandProfile(asset.hand)) ||
    asset.schemaVersion !== 1 ||
    !finite(asset.unitsPerEm ?? Number.NaN) ||
    (asset.unitsPerEm ?? 0) <= 0 ||
    !finite(asset.ascent ?? Number.NaN) ||
    !finite(asset.descent ?? Number.NaN) ||
    !finite(asset.defaultAdvance ?? Number.NaN) ||
    !Array.isArray(asset.glyphs) ||
    asset.glyphs.length === 0 ||
    asset.glyphs.length > MAX_ASSET_GLYPHS
  ) {
    throw new CompilationError('INVALID_HANDWRITING_ASSET');
  }
  const sequences = new Set<string>();
  let totalPoints = 0;
  for (const glyph of asset.glyphs) {
    if (
      !exactKeys(glyph, [
        'unicodeSequence',
        'advanceWidth',
        'boundingBox',
        'variants',
      ]) ||
      typeof glyph.unicodeSequence !== 'string' ||
      glyph.unicodeSequence.length === 0 ||
      sequences.has(glyph.unicodeSequence) ||
      !finite(glyph.advanceWidth) ||
      glyph.advanceWidth <= 0 ||
      !Array.isArray(glyph.variants) ||
      glyph.variants.length === 0 ||
      glyph.variants.length > MAX_VARIANTS_PER_GLYPH
    ) {
      throw new CompilationError('INVALID_HANDWRITING_ASSET');
    }
    if (
      !exactKeys(glyph.boundingBox, ['minX', 'minY', 'maxX', 'maxY']) ||
      !finite(glyph.boundingBox.minX) ||
      !finite(glyph.boundingBox.minY) ||
      !finite(glyph.boundingBox.maxX) ||
      !finite(glyph.boundingBox.maxY) ||
      glyph.boundingBox.minX > glyph.boundingBox.maxX ||
      glyph.boundingBox.minY > glyph.boundingBox.maxY ||
      Object.values(glyph.boundingBox).some(
        (coordinate) => Math.abs(coordinate) > MAX_ABSOLUTE_COORDINATE,
      )
    ) {
      throw new CompilationError('INVALID_HANDWRITING_ASSET');
    }
    sequences.add(glyph.unicodeSequence);
    for (const variant of glyph.variants) {
      if (
        !exactKeys(
          variant,
          variant.cursive === undefined
            ? ['id', 'strokes']
            : ['id', 'strokes', 'cursive'],
        ) ||
        typeof variant.id !== 'string' ||
        variant.id.length === 0 ||
        !Array.isArray(variant.strokes) ||
        variant.strokes.length > MAX_STROKES_PER_GLYPH
      ) {
        throw new CompilationError('INVALID_HANDWRITING_ASSET');
      }
      if (variant.cursive !== undefined) assertCursiveAnchors(variant.cursive);
      for (const stroke of variant.strokes) {
        if (
          !exactKeys(stroke, ['points', 'closed']) ||
          typeof stroke.closed !== 'boolean' ||
          !Array.isArray(stroke.points) ||
          stroke.points.length < 2 ||
          stroke.points.length > MAX_POINTS_PER_STROKE
        ) {
          throw new CompilationError('INVALID_HANDWRITING_GEOMETRY');
        }
        const distinct = new Set<string>();
        for (const point of stroke.points) {
          if (
            !exactKeys(point, ['x', 'y']) ||
            !finite(point.x) ||
            !finite(point.y) ||
            Math.abs(point.x) > MAX_ABSOLUTE_COORDINATE ||
            Math.abs(point.y) > MAX_ABSOLUTE_COORDINATE
          ) {
            throw new CompilationError('INVALID_HANDWRITING_GEOMETRY');
          }
          distinct.add(`${point.x}:${point.y}`);
          totalPoints += 1;
          if (totalPoints > MAX_TOTAL_POINTS) {
            throw new CompilationError('INVALID_HANDWRITING_GEOMETRY');
          }
        }
        if (distinct.size < 2)
          throw new CompilationError('INVALID_HANDWRITING_GEOMETRY');
      }
    }
  }
  return asset as HandwritingAsset;
}

const MAX_HAND_WORDS = 200;
const MAX_HAND_WORD_LENGTH = 40;

function validHandWord(word: unknown): boolean {
  if (typeof word !== 'object' || word === null) return false;
  const { text, widthEm, gapAfterEm } = word as Record<string, unknown>;
  return (
    exactKeys(
      word,
      gapAfterEm === undefined
        ? ['text', 'widthEm']
        : ['text', 'widthEm', 'gapAfterEm'],
    ) &&
    typeof text === 'string' &&
    text.length > 0 &&
    text.length <= MAX_HAND_WORD_LENGTH &&
    typeof widthEm === 'number' &&
    finite(widthEm) &&
    widthEm > 0 &&
    widthEm < 100 &&
    (gapAfterEm === undefined ||
      (typeof gapAfterEm === 'number' &&
        finite(gapAfterEm) &&
        gapAfterEm >= 0 &&
        gapAfterEm < 100))
  );
}

function validHandProfile(hand: unknown): boolean {
  if (typeof hand !== 'object' || hand === null) return false;
  const { source, words } = hand as Record<string, unknown>;
  return (
    exactKeys(hand, words === undefined ? ['source'] : ['source', 'words']) &&
    (source === 'pen' || source === 'scan') &&
    (words === undefined ||
      (Array.isArray(words) &&
        words.length <= MAX_HAND_WORDS &&
        words.every(validHandWord)))
  );
}

/** Every stroke of the hand is the path of a pen, in writing order. */
export function isPenHand(asset: HandwritingAsset): boolean {
  return asset.hand?.source === 'pen';
}

function assertCursiveAnchors(anchors: unknown): void {
  const point = (value: unknown) =>
    typeof value === 'object' &&
    value !== null &&
    exactKeys(value, ['x', 'y']) &&
    finite((value as { x: number }).x) &&
    finite((value as { y: number }).y) &&
    Math.abs((value as { x: number }).x) <= MAX_ABSOLUTE_COORDINATE &&
    Math.abs((value as { y: number }).y) <= MAX_ABSOLUTE_COORDINATE;
  if (
    typeof anchors !== 'object' ||
    anchors === null ||
    !Object.keys(anchors).every((key) =>
      ['entry', 'exit', 'form'].includes(key),
    )
  ) {
    throw new CompilationError('INVALID_HANDWRITING_ASSET');
  }
  const { entry, exit, form } = anchors as CursiveAnchors;
  // a word start has no entry; a word end and «Г», «П», «Т» have no exit
  const entryRequired = form !== 'initial' && form !== 'free';
  const exitRequired = form === undefined || form === 'medial';
  if (
    (form !== undefined &&
      !['initial', 'medial', 'final', 'free'].includes(form)) ||
    (entry === undefined ? entryRequired : !point(entry)) ||
    (form === 'initial' && entry !== undefined) ||
    (exit === undefined ? exitRequired : !point(exit)) ||
    (form === 'final' && exit !== undefined) ||
    (entry !== undefined && exit !== undefined && exit.x <= entry.x)
  ) {
    throw new CompilationError('INVALID_HANDWRITING_ASSET');
  }
}

/**
 * Deterministic variant choice. Print text never takes the joined-writing
 * («пропись») form; a print glyph that only has that form falls back to it.
 */
function variantFor(glyph: HandwritingGlyph, seed: string, sourceId: string) {
  const candidates = printVariants(glyph);
  const pool = candidates.length > 0 ? candidates : glyph.variants;
  const digest = createHash('sha256')
    .update(`${seed}:${sourceId}:${glyph.unicodeSequence}`)
    .digest();
  return pool[digest.readUInt32BE(0) % pool.length];
}

/** A cross-out runs this far (share of the letter size) past the slip. */
export const STRIKE_OVERSHOOT_EM = 0.12;
/** Width of one zig of a scribble (share of the letter size). */
export const SCRIBBLE_STEP_EM = 0.09;
/** Share of cross-outs that go back over the slip a second time. */
export const STRIKE_BACK_SHARE = 0.45;

/**
 * Crosses out each slip of the pen on the page (letters laid out
 * `struck`): a wavering line through the middle of their ink, now and then
 * back again, written right after the slip and before the word that
 * follows it.
 */
/** The height below which `share` of the ink of the chosen strokes lies. */
function inkLevel(
  strokes: readonly Polyline[],
  chosen: (stroke: Polyline) => boolean,
  share: number,
): number {
  const ys = strokes
    .filter(chosen)
    .flatMap((stroke) => stroke.points.map((point) => point.yMm))
    .sort((a, b) => a - b);
  return ys[Math.min(ys.length - 1, Math.floor(ys.length * share))] ?? 0;
}

function strikeSlips(
  page: LayoutPage,
  groups: Map<string, StrokeGroup>,
  seed: string,
  naturalVariation: boolean,
): void {
  const glyphs = page.glyphs;
  for (let start = 0; start < glyphs.length; start += 1) {
    const kind = glyphs[start]!.struck;
    if (kind === undefined) continue;
    let end = start;
    while (
      end + 1 < glyphs.length &&
      glyphs[end + 1]!.struck === kind &&
      glyphs[end + 1]!.baselineYMm === glyphs[start]!.baselineYMm
    )
      end += 1;
    const first = glyphs[start]!;
    const ids = new Set(glyphs.slice(start, end + 1).map((glyph) => glyph.id));
    const group = groups.get(
      `${page.pageNumber}:${first.dependencyKey}:${first.toolId}`,
    );
    start = end;
    if (group === undefined) continue;
    const owned = (stroke: Polyline) =>
      ids.has(stroke.sourceId.split(':').slice(0, 2).join(':'));
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let last = -1;
    for (const [index, stroke] of group.strokes.entries()) {
      if (!owned(stroke)) continue;
      last = index;
      for (const point of stroke.points) {
        minX = Math.min(minX, point.xMm);
        maxX = Math.max(maxX, point.xMm);
        minY = Math.min(minY, point.yMm);
        maxY = Math.max(maxY, point.yMm);
      }
    }
    if (last < 0) continue;
    const size = first.heightMm;
    const [wave = 0, tilt = 0, back = 0] = naturalVariation
      ? spread(`${seed}:strike:${first.id}`, 3)
      : [0, 0, 1];
    const height = Math.max(maxY - minY, 0.3 * size);
    let points: Point[];
    if (kind === 'line') {
      // through the body of the letters: tails below the line don't count
      const middle = inkLevel(group.strokes, owned, 0.45);
      const from = minX - STRIKE_OVERSHOOT_EM * size * 0.5;
      const to = maxX + STRIKE_OVERSHOOT_EM * size;
      const line = (x0: number, x1: number, y: number, rise: number) =>
        Array.from({ length: 9 }, (_, index) => {
          const t = index / 8;
          return {
            xMm: x0 + (x1 - x0) * t,
            yMm:
              y -
              rise * t +
              0.04 * size * wave * Math.sin(t * Math.PI * 2 + tilt * 3),
          };
        });
      points = line(from, to, middle, 0.06 * size * tilt);
      if ((back + 1) / 2 < STRIKE_BACK_SHARE)
        points.push(
          ...line(to, from, middle + 0.12 * size, -0.04 * size).slice(1),
        );
    } else if (kind === 'scribble') {
      // the whole word hidden under a dense zigzag, there and back
      const top = inkLevel(group.strokes, owned, 0.02);
      const bottom = inkLevel(group.strokes, owned, 0.98);
      const from = minX - 0.08 * size;
      const to = maxX - 0.04 * size;
      const step = SCRIBBLE_STEP_EM * size;
      const zigs = Math.max(4, Math.ceil((to - from) / step));
      points = [];
      for (const pass of [0, 1]) {
        for (let index = 0; index <= zigs; index += 1) {
          const t = index / zigs;
          const x = pass === 0 ? from + (to - from) * t : to - (to - from) * t;
          const [jx = 0, jy = 0] = naturalVariation
            ? spread(`${seed}:scribble:${first.id}:${pass}:${index}`, 2)
            : [0, 0];
          // a hand's zigzag: uneven steps, leant strokes, short and long
          const low = index % 2 === 1;
          points.push({
            xMm:
              x +
              jx * step * 0.6 +
              (low ? step * 0.35 : 0) +
              (pass === 1 ? step * 0.5 : 0),
            yMm: (low ? bottom : top) + jy * 0.12 * (bottom - top),
          });
        }
      }
    } else if (kind === 'insert') {
      // a caret below the line, pointing up at the gap the letter goes in
      // the line's own ink: its foot and the height of its small letters
      const near = new Set(
        glyphs
          .slice(Math.max(0, start - 3), end + 4)
          .filter((glyph) => glyph.struck === undefined)
          .map((glyph) => glyph.id),
      );
      const beside = (stroke: Polyline) =>
        near.has(stroke.sourceId.split(':').slice(0, 2).join(':'));
      const foot = inkLevel(group.strokes, beside, 0.85);
      const tall = Math.max(foot - inkLevel(group.strokes, beside, 0.15), 1);
      const middle = (minX + maxX) / 2 + 0.05 * tall * wave;
      const half = 0.35 * tall;
      points = [
        { xMm: middle - half, yMm: foot + 0.75 * tall },
        { xMm: middle, yMm: foot + 0.1 * tall },
        { xMm: middle + half * (1 + 0.15 * tilt), yMm: foot + 0.7 * tall },
      ];
    } else {
      // a blot: tight loops wound over the letters until they are dark
      const middle = (minY + maxY) / 2;
      const radius = 0.5 * height;
      const turns = Math.max(5, Math.ceil((maxX - minX) / (0.22 * size)));
      const count = turns * 10;
      points = [];
      for (const pass of [0, 1]) {
        for (let index = 0; index <= count; index += 1) {
          const t = index / count;
          const angle = t * turns * 2 * Math.PI + pass * 1.3 + wave;
          const x =
            pass === 0 ? minX + (maxX - minX) * t : maxX - (maxX - minX) * t;
          points.push({
            xMm: x + radius * 0.6 * Math.cos(angle),
            yMm: middle + radius * (0.85 - 0.25 * pass) * Math.sin(angle),
          });
        }
      }
    }
    group.strokes.splice(last + 1, 0, {
      sourceId: `${first.id}:strike`,
      sourceReference: first.sourceReference,
      category: first.category,
      pageNumber: page.pageNumber,
      dependencyKey: first.dependencyKey,
      toolId: first.toolId,
      points,
      reversible: false,
      closed: false,
      written: true,
    });
  }
}

/**
 * Letters open to the right: a join cutting through one turns it into
 * another letter («с» into «е»). An oval («а», «о») takes it in.
 */
export const OPEN_LETTERS = 'сС';

/** Share of a join, at its letter end, where touching the letter is its arrival. */
export const JOIN_ARRIVAL_SHARE = 0.2;

/**
 * Whether the straight way from a tail to the next letter's entry crosses
 * that letter's own ink before it arrives.
 */
export function cutsThroughInk(
  from: Point,
  to: Point,
  strokes: readonly (readonly Point[])[],
): boolean {
  const end = {
    xMm: from.xMm + (to.xMm - from.xMm) * (1 - JOIN_ARRIVAL_SHARE),
    yMm: from.yMm + (to.yMm - from.yMm) * (1 - JOIN_ARRIVAL_SHARE),
  };
  const cross = (o: Point, a: Point, b: Point) =>
    (a.xMm - o.xMm) * (b.yMm - o.yMm) - (a.yMm - o.yMm) * (b.xMm - o.xMm);
  for (const stroke of strokes)
    for (let index = 1; index < stroke.length; index += 1) {
      const a = stroke[index - 1]!;
      const b = stroke[index]!;
      if (
        cross(from, end, a) * cross(from, end, b) < 0 &&
        cross(a, b, from) * cross(a, b, end) < 0
      )
        return true;
    }
  return false;
}

@Injectable()
export class HandwritingEngine {
  /**
   * `naturalVariation` (on by default) gives the writing the drift of a
   * hand: no letter is written as its stored sample (see
   * `letter-variety.ts`), the baseline floats, and the pen is now and then
   * lifted inside a long word. It applies to «пропись» and to the print
   * text of a traced hand; an outline font is written as it is.
   */
  vectorize(
    layout: PageLayout,
    sourceAsset: HandwritingAsset,
    seed: string,
    options: { naturalVariation?: boolean } = {},
  ): StrokeGroup[] {
    // Latin capitals as tall as the Cyrillic ones
    const asset = evenScripts(sourceAsset);
    const naturalVariation = options.naturalVariation ?? true;
    const tracedHand = isTracedHand(asset.glyphs);
    // pen strokes are whole and in writing order: written as they are
    const penHand = isPenHand(asset);
    const glyphs = new Map(
      asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
    );
    const groupMap = new Map<string, StrokeGroup>();
    for (const page of layout.pages) {
      // Exit point (mm) of the previous joined-writing letter on the page.
      let previousExit: Point | null = null;
      // the direction the pen leaves that exit in
      let previousExitDirection: Point | undefined;
      // height of that exit in the letter's own units
      let previousExitFontY: number | null = null;
      // id of the first letter of the word being written
      let wordStart: string | null = null;
      // how far the line is moved right so letters do not run into each
      // other (mm), the line it belongs to and the right of the last letter
      let pushMm = 0;
      let pushLine: number | null = null;
      let previousRight: number | null = null;
      // the ink of that letter on the sheet
      let previousInk: Point[][] | null = null;
      // pen hand: where the pen stopped, the way it was going, and the dots
      // and breves of the word, written once the word is
      let previousPenEnd: Point | null = null;
      let previousPenDirection: Point | undefined;
      let previousPenLine: readonly Point[] | null = null;
      const wordMarks: { group: StrokeGroup; line: Polyline }[] = [];
      const flushMarks = () => {
        for (const { group, line } of wordMarks) group.strokes.push(line);
        wordMarks.length = 0;
      };
      for (const placement of page.glyphs) {
        if (placement.word?.index === 0 || placement.baselineYMm !== pushLine) {
          flushMarks();
          previousPenEnd = null;
          previousPenLine = null;
          previousPenDirection = undefined;
        }
        const glyph = glyphs.get(placement.character);
        if (glyph === undefined) {
          throw new CompilationError(
            'MISSING_GLYPH',
            placement.sourceReference,
          );
        }
        let variant =
          placement.variantId === undefined
            ? variantFor(glyph, seed, placement.id)
            : glyph.variants.find(
                (candidate) => candidate.id === placement.variantId,
              );
        if (variant === undefined)
          throw new CompilationError('MISSING_GLYPH_VARIANT');
        const joined =
          placement.variantId !== undefined && variant.cursive !== undefined;
        // a joined letter keeps the height of the others
        const body = joined ? letterBody(asset) : undefined;
        if (body !== undefined) variant = evenLetter(variant, body);
        // the letter varies when it is joined writing or a traced hand
        const varies = naturalVariation && (joined || tracedHand);
        // a letter with one sample (most capitals) is not blended: its
        // shape changes more on its own, so its copies do not repeat
        let blended = false;
        // A traced hand is not blended: its two samples of a letter are
        // traced in different pieces, and a shape between them comes out
        // as another letter («и» as «а», «и» as «ı»). It takes one sample
        // or the other as it is.
        if (varies && penHand) {
          // a shape between two samples of the letter
          const partners = blendPartners(
            variant,
            joined ? glyph.variants : printVariants(glyph),
          );
          if (partners.length > 0) {
            const [pick = 0, share = 0] = spread(
              `${seed}:blend:${placement.id}`,
              2,
            );
            const partner =
              partners[
                Math.min(
                  partners.length - 1,
                  Math.floor(((pick + 1) / 2) * partners.length),
                )
              ]!;
            variant =
              blendVariants(
                variant,
                partner,
                BLEND_MIN_SHARE +
                  ((BLEND_MAX_SHARE - BLEND_MIN_SHARE) * (share + 1)) / 2,
                asset.unitsPerEm,
              ) ?? variant;
            blended = true;
          }
        }
        const bounds = page.printableBounds;
        // a word is named by its first letter: all its letters vary together
        if (placement.word?.index === 0) wordStart = placement.id;
        const context = letterContext(
          fatigue(
            page.pageNumber,
            (placement.baselineYMm - bounds.minY) /
              Math.max(1, bounds.maxY - bounds.minY),
          ),
          placement.word,
          placement.word === undefined || wordStart === null
            ? undefined
            : `${seed}:${wordStart}`,
        );
        const scale = placement.heightMm / asset.unitsPerEm;
        // a traced comma or full stop goes where a hand puts it on the line
        const lift =
          tracedHand && !joined
            ? punctuationShift(placement.character, variant, printBody(asset))
            : 0;
        const plainSheet = (point: { x: number; y: number }): Point => ({
          xMm: placement.xMm + point.x * scale,
          yMm:
            placement.baselineYMm -
            placement.heightMm +
            (point.y + lift) * scale,
        });
        const key = `${page.pageNumber}:${placement.dependencyKey}:${placement.toolId}`;
        const group = groupMap.get(key) ?? {
          pageNumber: page.pageNumber,
          dependencyKey: placement.dependencyKey,
          toolId: placement.toolId,
          strokes: [],
        };
        // a joined form is written with its connections made short
        const written =
          placement.variantId !== undefined && variant.cursive !== undefined
            ? writtenForm(
                variant as typeof variant & {
                  cursive: NonNullable<typeof variant.cursive>;
                },
                asset.unitsPerEm,
                letterBody(asset),
                !penHand,
              )
            : null;
        // a traced letter is written in whole movements, not in the pieces
        // the tracer broke it into
        const letterStrokes = written?.strokes ?? variant.strokes;
        const traced = written !== null || tracedHand;
        const wholeStrokes =
          traced && !penHand
            ? chainStrokes(letterStrokes, asset.unitsPerEm)
            : letterStrokes;
        const sourceStrokes = varies
          ? varyLoops(
              // a joined letter's strokes meet its joins: they stay
              joined
                ? wholeStrokes
                : shiftStrokes(
                    wholeStrokes,
                    `${seed}:letter:${placement.id}`,
                    asset.unitsPerEm,
                    context.amount,
                  ),
              `${seed}:letter:${placement.id}`,
              context.amount,
            )
          : wholeStrokes;
        let toSheet = plainSheet;
        if (varies) {
          // the letter varies around the bottom of its ink; the line drifts
          let minX = Number.POSITIVE_INFINITY;
          let maxX = Number.NEGATIVE_INFINITY;
          let minY = Number.POSITIVE_INFINITY;
          let maxY = Number.NEGATIVE_INFINITY;
          for (const stroke of sourceStrokes)
            for (const point of stroke.points) {
              minX = Math.min(minX, point.x);
              maxX = Math.max(maxX, point.x);
              minY = Math.min(minY, point.y);
              maxY = Math.max(maxY, point.y);
            }
          const foot = Math.min(maxY, asset.unitsPerEm);
          const vary = letterVariation(
            `${seed}:letter:${placement.id}`,
            asset.unitsPerEm,
            { x: (minX + maxX) / 2, y: foot },
            context,
            blended
              ? joined
                ? letterBody(asset)
                : printBody(asset)
              : // its own height: a capital changes over all of it
                minY < foot
                ? { top: minY, baseline: foot }
                : undefined,
            blended ? 1 : SINGLE_SAMPLE_SHAPE_BOOST,
          );
          // a letter written apart (print, Latin, code) is set down by hand:
          // its gap to the last letter and its height on the line differ
          const [apartX = 0, apartY = 0] = joined
            ? [0, 0]
            : spread(`${seed}:apart:${placement.id}`, 2);
          const apart = {
            xMm: PRINT_GAP_SPREAD_EM * placement.heightMm * apartX,
            yMm: PRINT_BOUNCE_EM * placement.heightMm * apartY,
          };
          const varied = (point: { x: number; y: number }): Point => {
            const sheet = plainSheet(vary(point));
            const shift = lineShiftMm(
              seed,
              page.pageNumber,
              placement.baselineYMm,
              plainSheet(point).xMm,
              page.printableBounds.minX,
            );
            return {
              xMm: sheet.xMm + shift.xMm + apart.xMm,
              yMm:
                sheet.yMm +
                shift.yMm +
                apart.yMm +
                lineDriftMm(
                  seed,
                  page.pageNumber,
                  placement.baselineYMm,
                  plainSheet(point).xMm,
                  placement.heightMm,
                ),
            };
          };
          // at the edge of the printable area the letter stays as laid out
          if (
            sourceStrokes.every((stroke) =>
              inside(stroke.points.map(varied), page.printableBounds),
            )
          )
            toSheet = varied;
        }
        // Varied letters (a blend of two samples, leaning, larger) may run
        // into the letter before them, which the layout cannot know: such a
        // letter moves right, and so does the rest of the line, until the
        // spaces between words take the shift back.
        if (placement.baselineYMm !== pushLine) {
          pushLine = placement.baselineYMm;
          pushMm = 0;
          previousRight = null;
          previousInk = null;
        }
        // A hand with measured gaps keeps them: the shift is taken back only
        // as far as its own narrow gaps allow.
        if (placement.word?.index === 0)
          pushMm = Math.max(
            0,
            pushMm -
              (handMinWordGapEm(asset) === null
                ? PUSH_ABSORB_EM
                : HAND_PUSH_ABSORB_EM) *
                placement.heightMm,
          );
        const printed = printBody(asset);
        const xHeightEm =
          printed === undefined
            ? FALLBACK_X_HEIGHT_EM
            : (printed.baseline - printed.top) / asset.unitsPerEm;
        {
          const wordStart = placement.word?.index === 0;
          // How far `shape` must move right to keep clear of the letter
          // before it. Between words: the whole letters, a word gap apart.
          // Inside a word: band by band of height, so a leaning letter may
          // reach over the foot of the next one, as in a hand, but no line
          // of one letter ever runs into the other.
          const needFor = (
            shape: (point: { x: number; y: number }) => Point,
            push: number,
          ): number => {
            if (previousRight === null || previousInk === null) return 0;
            const ink = sourceStrokes.map((stroke) =>
              stroke.points.map((point) => {
                const sheet = shape(point);
                return { xMm: sheet.xMm + push, yMm: sheet.yMm };
              }),
            );
            if (wordStart) {
              let minInk = Number.POSITIVE_INFINITY;
              for (const points of ink)
                for (const point of points)
                  minInk = Math.min(minInk, point.xMm);
              const handGap = handMinWordGapEm(asset);
              const minGapMm =
                handGap === null
                  ? WORD_MIN_GAP_X_HEIGHTS * xHeightEm * placement.heightMm
                  : handGap * placement.heightMm;
              return Math.max(0, previousRight + minGapMm - minInk);
            }
            const overlap = inkOverlapMm(
              previousInk,
              ink,
              LETTER_BAND_EM * placement.heightMm,
              (placement.joinPrevious === true
                ? LETTER_GAP_EM
                : PRINT_LETTER_GAP_EM) * placement.heightMm,
            );
            return placement.joinPrevious === true && previousPenLine !== null
              ? Math.max(
                  overlap,
                  loopClearMm(
                    previousPenLine,
                    ink,
                    LOOP_GAP_X_HEIGHTS * xHeightEm * placement.heightMm,
                  ),
                )
              : overlap;
          };
          const fitsSheet = (
            shape: (point: { x: number; y: number }) => Point,
            push: number,
          ) =>
            sourceStrokes.every((stroke) =>
              inside(
                stroke.points.map((point) => {
                  const sheet = shape(point);
                  return { xMm: sheet.xMm + push, yMm: sheet.yMm };
                }),
                page.printableBounds,
              ),
            );
          let shape = toSheet;
          let push = pushMm + needFor(shape, pushMm);
          // at the edge of the sheet the letter is written as laid out
          // (unvaried) before it is allowed to touch its neighbour
          if (push > 0 && !fitsSheet(shape, push) && shape !== plainSheet) {
            shape = plainSheet;
            push = pushMm + needFor(shape, pushMm);
          }
          if (push > 0 && !fitsSheet(shape, push)) push = 0;
          pushMm = push;
          toSheet =
            push > 0
              ? (point) => {
                  const sheet = shape(point);
                  return { xMm: sheet.xMm + push, yMm: sheet.yMm };
                }
              : shape;
        }
        {
          // A varied letter at the edge of the sheet (a stroke shifted, a
          // loop widened, a blend of two samples) may reach a little past
          // it even unvaried: it moves back inside as a whole.
          const placed = toSheet;
          const nudge = edgeNudge(
            sourceStrokes.flatMap((stroke) => stroke.points.map(placed)),
            page.printableBounds,
          );
          if (nudge.xMm !== 0 || nudge.yMm !== 0)
            toSheet = (point) => {
              const sheet = placed(point);
              return { xMm: sheet.xMm + nudge.xMm, yMm: sheet.yMm + nudge.yMm };
            };
        }
        const sheetStrokes = sourceStrokes.map((stroke) =>
          stroke.points.map(toSheet),
        );
        // the next letter keeps clear of this one
        let letterRight: number | null = null;
        for (const points of sheetStrokes)
          for (const point of points)
            letterRight =
              letterRight === null
                ? point.xMm
                : Math.max(letterRight, point.xMm);
        previousRight = letterRight;
        previousInk = sheetStrokes;
        const reachMm = placement.heightMm * ANCHOR_REACH_EM;
        if (penHand) {
          // The pen goes on from where it is: the join runs from the end of
          // the last line of the letter before to where this letter's pen
          // starts, both as the client wrote them. Dots and the breve
          // («ё», «й», «i») are put on after the word, as a hand does.
          const lines = sourceStrokes.map((stroke, strokeIndex) =>
            this.letterLine(
              placement,
              page,
              sheetStrokes[strokeIndex]!,
              `${placement.id}:stroke:${strokeIndex + 1}`,
              stroke.closed,
              traced,
              false,
            ),
          );
          const marks = markStrokes(sourceStrokes, asset, joined);
          const body = lines.filter((_, index) => !marks.has(index));
          // the line and x-height of this letter as it is written
          const lineYMm =
            printed === undefined
              ? placement.baselineYMm
              : toSheet({ x: 0, y: printed.baseline }).yMm;
          const xHeightMm =
            printed === undefined
              ? xHeightEm * placement.heightMm
              : lineYMm - toSheet({ x: 0, y: printed.top }).yMm;
          // from the flag of «б» or the foot of «ф» the pen is lifted; after
          // a letter ending away from the line it comes down again at the
          // bottom of that letter and the join goes on from there
          if (
            previousPenEnd !== null &&
            (outsideJoinBand(previousPenEnd, lineYMm, xHeightMm) ||
              (previousPenLine !== null &&
                endsGoingBack(previousPenLine, lineYMm, xHeightMm)))
          ) {
            const restart =
              placement.joinPrevious === true &&
              previousPenLine !== null &&
              outsideJoinBand(previousPenEnd, lineYMm, xHeightMm)
                ? restartPoint(previousPenLine, lineYMm, xHeightMm)
                : undefined;
            previousPenEnd = restart ?? null;
            previousPenLine = null;
            previousPenDirection = undefined;
          }
          // a line entered from its other end has no lead-in to trim
          let reversed = false;
          // «ф»: left bowl, stem, right bowl, on from the right
          const rebuilt =
            body[0] === undefined
              ? undefined
              : writeStemLetter(body[0].points, lineYMm, xHeightMm);
          if (rebuilt !== undefined && body[0] !== undefined) {
            body[0] = { ...body[0], points: rebuilt };
            reversed = true;
          } else if (
            placement.joinPrevious === true &&
            previousPenEnd !== null &&
            body[0] !== undefined
          ) {
            const entered = enterFromBody(body[0].points, lineYMm, xHeightMm);
            reversed = entered[0] !== body[0].points[0];
            body[0] = { ...body[0], points: entered };
          }
          let enteredLoop = false;
          if (
            placement.joinPrevious === true &&
            previousPenEnd !== null &&
            body[0] !== undefined &&
            !reversed &&
            !risesOverBand(body[0].points, lineYMm, xHeightMm)
          ) {
            const entered = enterLoop(body[0].points, previousPenEnd);
            enteredLoop = entered.loop;
            body[0] = { ...body[0], points: entered.points };
          }
          if (
            placement.joinPrevious === true &&
            previousPenLine !== null &&
            body[0] !== undefined &&
            !enteredLoop &&
            !reversed
          )
            body[0] = {
              ...body[0],
              points: trimUnderLoop(
                previousPenLine,
                body[0].points,
                LOOP_GAP_X_HEIGHTS * xHeightEm * placement.heightMm,
              ),
            };
          let start = body[0]?.points[0];
          const left =
            placement.joinPrevious === true &&
            previousPenLine !== null &&
            start !== undefined
              ? leaveLoop(previousPenLine, start)
              : [];
          const retraced =
            left.length === 0 &&
            placement.joinPrevious === true &&
            previousPenLine !== null &&
            previousPenEnd !== null &&
            start !== undefined &&
            start.xMm > previousPenEnd.xMm
              ? retraceToRight(previousPenLine)
              : [];
          const back = left.length > 0 ? left : retraced;
          if (left.length > 0 && body[0] !== undefined && !reversed) {
            body[0] = {
              ...body[0],
              points: skipLowLeadIn(
                body[0].points,
                back.at(-1)!,
                xHeightEm * placement.heightMm,
              ),
            };
            start = body[0].points[0];
          }
          if (back.length > 0) {
            previousPenEnd = back.at(-1)!;
            // on along the line, not on down
            previousPenDirection = undefined;
          }
          if (
            placement.joinPrevious === true &&
            previousPenEnd !== null &&
            start !== undefined &&
            // (no random lifts: where this hand lifts the pen shows in its
            // own letters) a hand lifts the pen rather than going back over
            // the letter
            start.xMm >=
              previousPenEnd.xMm - PEN_BACKTRACK_EM * placement.heightMm &&
            Math.hypot(
              start.xMm - previousPenEnd.xMm,
              start.yMm - previousPenEnd.yMm,
            ) > CONNECTOR_MIN_GAP_MM &&
            // a join cutting through the letter (into the top of «с»)
            // makes another letter of it («е»): the pen is lifted
            !(
              OPEN_LETTERS.includes(placement.character) &&
              cutsThroughInk(
                previousPenEnd,
                start,
                body.map((stroke) => stroke.points),
              )
            )
          ) {
            let points = connectorPoints(previousPenEnd, start, 8, {
              ...(previousPenDirection === undefined
                ? {}
                : { exit: previousPenDirection }),
              entry: lineDirection(body[0]!.points, 'start'),
              arriveLevel: enteredLoop,
            });
            if (!inside(points, page.printableBounds))
              points = connectorPoints(previousPenEnd, start);
            if (back.length > 0) points = [...back.slice(0, -1), ...points];
            const connector: Polyline = {
              sourceId: `${placement.id}:connector`,
              sourceReference: placement.sourceReference,
              category: placement.category,
              pageNumber: page.pageNumber,
              dependencyKey: placement.dependencyKey,
              toolId: placement.toolId,
              points: points.map(clampOnSheet(page.printableBounds)),
              reversible: false,
              closed: false,
              written: true,
            };
            this.assertInsideBounds(connector, page.printableBounds);
            group.strokes.push(connector);
          }
          group.strokes.push(...body);
          for (const [index, line] of lines.entries())
            if (marks.has(index)) wordMarks.push({ group, line });
          const last = body.at(-1)?.points;
          previousPenEnd = last?.at(-1) ?? null;
          previousPenLine = last ?? null;
          previousPenDirection =
            last === undefined ? undefined : lineDirection(last, 'end');
          groupMap.set(key, group);
          continue;
        }
        if (placement.joinPrevious === true && previousExit !== null) {
          const lifted =
            naturalVariation &&
            penLifted(seed, placement.id, placement.word?.length);
          let entry =
            written?.entry === undefined ? null : toSheet(written.entry);
          // the lead-in starts at the height of the tail (as laid out)
          if (entry !== null) {
            const cut = cutLeadIn(
              sheetStrokes,
              entry,
              previousExit,
              placement.heightMm * LEAD_IN_CUT_EM,
              reachMm,
            );
            // from a high tail the join goes to where the pen starts
            entry =
              cut ??
              (written?.start !== undefined &&
              previousExitFontY !== null &&
              joinsFromAbove(
                previousExitFontY,
                written.entry!.y,
                letterBody(asset),
              )
                ? toSheet(written.start)
                : entry);
          }
          if (
            entry !== null &&
            Math.hypot(
              entry.xMm - previousExit.xMm,
              entry.yMm - previousExit.yMm,
            ) > CONNECTOR_MIN_GAP_MM &&
            // a join that would cut through the letter (into the top of
            // «с») makes another letter of it («е»): the pen is lifted
            !(
              OPEN_LETTERS.includes(placement.character) &&
              cutsThroughInk(previousExit, entry, sheetStrokes)
            )
          ) {
            const entryDirection = naturalVariation
              ? anchorDirection(sheetStrokes, entry, 'entry', reachMm)
              : undefined;
            let points = connectorPoints(previousExit, entry, 8, {
              ...(previousExitDirection === undefined
                ? {}
                : { exit: previousExitDirection }),
              ...(entryDirection === undefined
                ? {}
                : { entry: entryDirection }),
            });
            if (!inside(points, page.printableBounds))
              points = connectorPoints(previousExit, entry);
            // a lifted pen comes down again on the way to the letter: the
            // start of the join is left out, the letters keep their places
            if (lifted) points = liftedJoin(points);
            if (points.length > 1) {
              const connector: Polyline = {
                sourceId: `${placement.id}:connector`,
                sourceReference: placement.sourceReference,
                category: placement.category,
                pageNumber: page.pageNumber,
                dependencyKey: placement.dependencyKey,
                toolId: placement.toolId,
                points: points.map(clampOnSheet(page.printableBounds)),
                reversible: !penHand,
                closed: false,
                written: true,
              };
              this.assertInsideBounds(connector, page.printableBounds);
              group.strokes.push(connector);
            }
          }
        }
        previousExit =
          written?.exit === undefined ? null : toSheet(written.exit);
        previousExitFontY = written?.exit?.y ?? null;
        previousExitDirection =
          previousExit === null || !naturalVariation
            ? undefined
            : anchorDirection(sheetStrokes, previousExit, 'exit', reachMm);
        // a joined traced letter is written in one movement, from where its
        // join comes in to where the next one leaves
        const landing =
          group.strokes.at(-1)?.sourceId === `${placement.id}:connector`
            ? (group.strokes.at(-1)!.points.at(-1) ?? null)
            : null;
        const whole =
          joined && traced && !penHand
            ? penPath(
                sourceStrokes.map((stroke, strokeIndex) => ({
                  points: sheetStrokes[strokeIndex]!,
                  closed: stroke.closed,
                })),
                landing,
                previousExit,
                {
                  snapMm: PEN_PATH_SNAP_EM * placement.heightMm,
                  maxRetraceMm: PEN_PATH_MAX_RETRACE_EM * placement.heightMm,
                },
              )
            : null;
        if (whole !== null) {
          group.strokes.push(
            this.letterLine(
              placement,
              page,
              whole.path,
              `${placement.id}:stroke:1`,
              false,
              traced,
              false,
            ),
          );
          for (const [index, piece] of whole.apart.entries())
            group.strokes.push(
              this.letterLine(
                placement,
                page,
                piece.points,
                `${placement.id}:stroke:${index + 2}`,
                piece.closed,
                traced,
                !piece.closed,
              ),
            );
        } else
          for (const [strokeIndex, stroke] of sourceStrokes.entries())
            group.strokes.push(
              this.letterLine(
                placement,
                page,
                sheetStrokes[strokeIndex]!,
                `${placement.id}:stroke:${strokeIndex + 1}`,
                stroke.closed,
                traced,
                !stroke.closed,
              ),
            );
        groupMap.set(key, group);
      }
      flushMarks();
      strikeSlips(page, groupMap, seed, naturalVariation);
      for (const picture of page.pictures ?? []) {
        const key = `${page.pageNumber}:${picture.dependencyKey}:${picture.toolId}`;
        const group = groupMap.get(key) ?? {
          pageNumber: page.pageNumber,
          dependencyKey: picture.dependencyKey,
          toolId: picture.toolId,
          strokes: [],
        };
        for (const [lineIndex, points] of picture.lines.entries()) {
          if (points.length < 2) continue;
          const polyline: Polyline = {
            sourceId: `${picture.id}:line:${lineIndex + 1}`,
            sourceReference: picture.sourceReference,
            category: picture.category,
            pageNumber: page.pageNumber,
            dependencyKey: picture.dependencyKey,
            toolId: picture.toolId,
            points,
            reversible: true,
            closed: false,
          };
          this.assertInsideBounds(polyline, page.printableBounds);
          group.strokes.push(polyline);
        }
        groupMap.set(key, group);
      }
    }
    // tails that would run into the line below are kept short
    const lineBody = printBody(asset);
    const lineXHeightEm =
      lineBody === undefined
        ? FALLBACK_X_HEIGHT_EM
        : (lineBody.baseline - lineBody.top) / asset.unitsPerEm;
    const lineEm =
      lineBody === undefined ? 0 : 1 - lineBody.baseline / asset.unitsPerEm;
    for (const page of layout.pages)
      clearLineTails(
        page,
        [...groupMap.values()]
          .filter((group) => group.pageNumber === page.pageNumber)
          .flatMap((group) => group.strokes),
        { xHeightEm: lineXHeightEm, lineEm },
      );
    return [...groupMap.values()].sort(
      (left, right) =>
        left.pageNumber - right.pageNumber ||
        left.dependencyKey.localeCompare(right.dependencyKey) ||
        left.toolId.localeCompare(right.toolId),
    );
  }

  /** One line of a letter on the sheet: a traced line as a pen's smooth curve. */
  private letterLine(
    placement: PageLayout['pages'][number]['glyphs'][number],
    page: PageLayout['pages'][number],
    sheet: Point[],
    sourceId: string,
    closed: boolean,
    traced: boolean,
    reversible: boolean,
  ): Polyline {
    const bounds = page.printableBounds;
    // A letter at the very edge of the sheet may come out a hair past it
    // (smoothing, a blend of two samples wider than the laid-out one): it
    // is pulled back onto the edge. Anything further out is a real error.
    const onSheet = snapOnSheet(bounds);
    const points = simplifyPoints(
      (traced && !closed ? smoothTrace(sheet) : sheet).map(onSheet),
      GLYPH_SIMPLIFY_MM,
    );
    const polyline: Polyline = {
      sourceId,
      sourceReference: placement.sourceReference,
      category: placement.category,
      pageNumber: page.pageNumber,
      dependencyKey: placement.dependencyKey,
      toolId: placement.toolId,
      points,
      reversible,
      closed,
      written: true,
    };
    this.assertInsideBounds(polyline, bounds);
    return polyline;
  }

  private assertInsideBounds(
    stroke: Polyline,
    bounds: { minX: number; minY: number; maxX: number; maxY: number },
  ): void {
    for (const point of stroke.points) {
      if (
        !finite(point.xMm) ||
        !finite(point.yMm) ||
        point.xMm < bounds.minX - 1e-8 ||
        point.xMm > bounds.maxX + 1e-8 ||
        point.yMm < bounds.minY - 1e-8 ||
        point.yMm > bounds.maxY + 1e-8
      ) {
        throw new CompilationError(
          'GEOMETRY_OUT_OF_BOUNDS',
          stroke.sourceReference,
        );
      }
    }
  }
}
