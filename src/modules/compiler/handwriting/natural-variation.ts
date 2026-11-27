import { createHash } from 'node:crypto';
import type { Point } from '../compilation.types.js';

/**
 * «Пропись» from one template sample per letter repeats every letter
 * exactly and lays every line on a ruler. A hand never does: each letter
 * comes out a little larger or smaller, leans a little more or less, sits a
 * little higher or lower, and the line itself drifts. These are the limits
 * of that drift, as a share of the em (the letter height box).
 */
export const LETTER_SCALE_SPREAD = 0.035;
/** Extra lean of one letter (shear, x per unit of height). */
export const LETTER_SHEAR_SPREAD = 0.045;
/** Up/down shift of one letter (em). */
export const LETTER_RISE_SPREAD = 0.025;
/** Smooth wobble of the letter's own shape (em). */
export const SHAPE_WOBBLE_EM = 0.008;
/** How far a line drifts up/down along its length (em). */
export const LINE_WAVE_EM = 0.03;
/** Length of one drift wave along the line (mm). */
export const LINE_WAVE_LENGTH_MM = 85;
/** Largest tilt of a whole line (rise per mm of run). */
export const LINE_TILT = 0.004;
/**
 * A hand never starts every line on one vertical: the start of a line
 * wanders by up to this much (mm) to the right or left of the margin.
 */
export const LINE_START_SPREAD_MM = 1.1;
/** Over this run from the margin (mm) the start shift fades out. */
export const LINE_START_FADE_MM = 50;
/** Up/down shift of a whole line, so line gaps differ (mm). */
export const LINE_GAP_SPREAD_MM = 0.3;
/** Share of joins where the pen is lifted inside a word. */
export const PEN_LIFT_SHARE = 0.07;

/** Longest part of a lead-in cut away to meet a high tail (em). */
export const LEAD_IN_CUT_EM = 0.3;
/** How far from an anchor its stroke end may lie (em). */
export const ANCHOR_REACH_EM = 0.08;
/** Horizontal room for the join from a tail to a cut lead-in (em). */
export const CUT_JOIN_GAP_EM = 0.06;

/**
 * Template letters are traced from a scan: short straight pieces with
 * corners a pen never makes. Corner cutting (Chaikin) rounds them; the ends
 * stay where they are, so pieces that meet keep meeting.
 */
export function smoothStroke(points: readonly Point[], rounds = 2): Point[] {
  let current = [...points];
  for (let round = 0; round < rounds && current.length >= 3; round += 1) {
    const next: Point[] = [current[0]!];
    for (let index = 0; index < current.length - 1; index += 1) {
      const a = current[index]!;
      const b = current[index + 1]!;
      next.push(
        { xMm: 0.75 * a.xMm + 0.25 * b.xMm, yMm: 0.75 * a.yMm + 0.25 * b.yMm },
        { xMm: 0.25 * a.xMm + 0.75 * b.xMm, yMm: 0.25 * a.yMm + 0.75 * b.yMm },
      );
    }
    next.push(current[current.length - 1]!);
    current = next;
  }
  return current;
}

/** Deterministic numbers in [-1, 1] for one key. */
export function spread(key: string, count: number): number[] {
  const digest = createHash('sha256').update(key).digest();
  const values: number[] = [];
  for (let index = 0; index < count; index += 1)
    values.push((digest.readUInt16BE((index * 2) % 30) / 0xffff) * 2 - 1);
  return values;
}

/** A deterministic non-negative whole number for choosing a sample. */
export function samplePick(key: string): number {
  return createHash('sha256').update(key).digest().readUInt32BE(0);
}

/** Up/down drift of a line at `xMm` (mm, positive is down the sheet). */
export function lineDriftMm(
  seed: string,
  pageNumber: number,
  baselineYMm: number,
  xMm: number,
  emMm: number,
): number {
  const [phase = 0, tilt = 0, waveLength = 0] = spread(
    `${seed}:line:${pageNumber}:${baselineYMm.toFixed(2)}`,
    3,
  );
  const length = LINE_WAVE_LENGTH_MM * (1 + 0.3 * waveLength);
  return (
    LINE_WAVE_EM *
      emMm *
      Math.sin((2 * Math.PI * xMm) / length + phase * Math.PI) +
    LINE_TILT * tilt * xMm
  );
}

/**
 * Shift of a point of a line (mm, y positive down the sheet): the start of
 * the line wanders off the margin and fades back over the first
 * `LINE_START_FADE_MM`, so the right edge stays where the layout put it;
 * the whole line sits a little higher or lower than its neighbours.
 */
export function lineShiftMm(
  seed: string,
  pageNumber: number,
  baselineYMm: number,
  xMm: number,
  marginXMm: number,
): Point {
  const [start = 0, gap = 0] = spread(
    `${seed}:line-shift:${pageNumber}:${baselineYMm.toFixed(2)}`,
    2,
  );
  const fade = Math.max(0, 1 - (xMm - marginXMm) / LINE_START_FADE_MM);
  return {
    xMm: LINE_START_SPREAD_MM * start * fade,
    yMm: LINE_GAP_SPREAD_MM * gap,
  };
}

/**
 * Per-letter transform in font units: the letter is scaled, leant and
 * shifted around its own baseline point (`pivot`), and its outline wobbles
 * smoothly so two copies of one letter never coincide.
 */
export function letterVariation(
  key: string,
  unitsPerEm: number,
  pivot: { x: number; y: number },
): (point: { x: number; y: number }) => { x: number; y: number } {
  const [scale = 0, shear = 0, rise = 0, fx = 0, fy = 0, px = 0, py = 0] =
    spread(key, 7);
  const k = 1 + LETTER_SCALE_SPREAD * scale;
  const s = LETTER_SHEAR_SPREAD * shear;
  const dy = LETTER_RISE_SPREAD * rise * unitsPerEm;
  const wobble = SHAPE_WOBBLE_EM * unitsPerEm;
  // a wave about a third of the letter long: bends strokes, keeps loops
  const frequencyX = (2 * Math.PI) / (unitsPerEm * (0.3 + 0.1 * fx));
  const frequencyY = (2 * Math.PI) / (unitsPerEm * (0.3 + 0.1 * fy));
  return (point) => {
    const x = pivot.x + (point.x - pivot.x) * k;
    const y = pivot.y + (point.y - pivot.y) * k;
    return {
      x:
        x -
        s * (y - pivot.y) +
        wobble * Math.sin(point.y * frequencyY + px * Math.PI),
      y: y + dy + wobble * Math.sin(point.x * frequencyX + py * Math.PI),
    };
  };
}

/** Whether the pen is lifted before this join (deterministic per letter). */
export function penLifted(seed: string, placementId: string): boolean {
  const [value = 0] = spread(`${seed}:lift:${placementId}`, 1);
  return (value + 1) / 2 < PEN_LIFT_SHARE;
}

/**
 * A tail that ends above the baseline flows straight into the next letter's
 * upstroke; a hand never dips back down to the baseline in between. The
 * lead-in of the next letter (the stroke starting at `entry`) is cut where
 * it climbs to the height of the previous `exit`, no further than
 * `maxCutMm` along the stroke. Returns the new entry, or undefined when the
 * lead-in is left whole. `strokes` is changed in place.
 */
export function cutLeadIn(
  strokes: Point[][],
  entry: Point,
  exit: Point,
  maxCutMm: number,
  reachMm: number,
): Point | undefined {
  // y grows down the sheet: the exit must be above the entry
  if (exit.yMm >= entry.yMm - 1e-6) return undefined;
  let found:
    { index: number; fromStart: boolean; distance: number } | undefined;
  for (const [index, points] of strokes.entries()) {
    if (points.length < 2) continue;
    for (const fromStart of [true, false]) {
      const end = fromStart ? points[0]! : points[points.length - 1]!;
      const distance = Math.hypot(end.xMm - entry.xMm, end.yMm - entry.yMm);
      if (found === undefined || distance < found.distance)
        found = { index, fromStart, distance };
    }
  }
  if (found === undefined || found.distance > reachMm) return undefined;
  const original = strokes[found.index]!;
  const ordered = found.fromStart ? original : [...original].reverse();
  let walked = 0;
  for (let index = 1; index < ordered.length; index += 1) {
    const a = ordered[index - 1]!;
    const b = ordered[index]!;
    const length = Math.hypot(b.xMm - a.xMm, b.yMm - a.yMm);
    if (b.yMm <= exit.yMm) {
      const t = (a.yMm - exit.yMm) / (a.yMm - b.yMm);
      const cut = { xMm: a.xMm + (b.xMm - a.xMm) * t, yMm: exit.yMm };
      // the join must still run forward, from the exit to the right
      if (cut.xMm <= exit.xMm) return undefined;
      const rest = [cut, ...ordered.slice(index)];
      if (rest.length < 2) return undefined;
      strokes[found.index] = found.fromStart ? rest : rest.reverse();
      return cut;
    }
    walked += length;
    if (walked > maxCutMm) return undefined;
  }
  return undefined;
}

/**
 * Direction the pen moves at an anchor of a letter (unit vector on the
 * sheet): leaving it at the exit, arriving at the entry. Found on the
 * stroke end nearest to the anchor, over `reachMm` of the stroke.
 */
export function anchorDirection(
  strokes: readonly Point[][],
  anchor: Point,
  kind: 'entry' | 'exit',
  reachMm: number,
): Point | undefined {
  let best:
    | { points: readonly Point[]; fromStart: boolean; distance: number }
    | undefined;
  for (const points of strokes) {
    if (points.length < 2) continue;
    for (const fromStart of [true, false]) {
      const end = fromStart ? points[0]! : points[points.length - 1]!;
      const distance = Math.hypot(end.xMm - anchor.xMm, end.yMm - anchor.yMm);
      if (best === undefined || distance < best.distance)
        best = { points, fromStart, distance };
    }
  }
  if (best === undefined || best.distance > reachMm) return undefined;
  const ordered = best.fromStart ? best.points : [...best.points].reverse();
  const end = ordered[0]!;
  let inner = ordered[1]!;
  for (const point of ordered.slice(1)) {
    inner = point;
    if (Math.hypot(point.xMm - end.xMm, point.yMm - end.yMm) >= reachMm) break;
  }
  // exit: the pen moves from the inside towards the end;
  // entry: from the end into the letter
  const dx = kind === 'exit' ? end.xMm - inner.xMm : inner.xMm - end.xMm;
  const dy = kind === 'exit' ? end.yMm - inner.yMm : inner.yMm - end.yMm;
  const length = Math.hypot(dx, dy);
  return length === 0 ? undefined : { xMm: dx / length, yMm: dy / length };
}
