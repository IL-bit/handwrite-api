import { createHash } from 'node:crypto';
import type { Point } from '../compilation.types.js';
import { type LetterContext, NEUTRAL_CONTEXT } from './letter-variety.js';

/**
 * «Пропись» from one template sample per letter repeats every letter
 * exactly and lays every line on a ruler. A hand never does: each letter
 * comes out a little larger or smaller, leans a little more or less, sits a
 * little higher or lower, and the line itself drifts. These are the limits
 * of that drift, as a share of the em (the letter height box).
 */
export const LETTER_SCALE_SPREAD = 0.02;
/** Extra lean of one letter (shear, x per unit of height). */
export const LETTER_SHEAR_SPREAD = 0.045;
/** Up/down shift of one letter (em). */
export const LETTER_RISE_SPREAD = 0.008;
/**
 * Slow sideways bend of the whole letter (em): a stroke comes out a little
 * steeper, a bowl rounder. Its wave is about a letter long, so it changes
 * the shape, not the outline. It only moves points sideways: an up-down
 * bend tips one half of a letter above the other, so its feet leave the
 * line and its tops the x-height, while a hand keeps both. Letter scale and
 * rise are kept small for the same reason: the client's own words scatter
 * no more than their template letters already do.
 */
export const SHAPE_BEND_EM = 0.02;
/**
 * A hand never writes one letter twice in the same proportions: one comes
 * out wider, one narrower at the top than at the foot, one with its bowl
 * or crossbar set higher. These change the shape of a letter smoothly over
 * its whole height, never in a short wave, and keep its foot on the line
 * and its top at the x-height: so repeated letters differ, also the print
 * (Latin) letters that have one sample in the font, without a shaking line.
 *
 * Width of the letter against its height (share).
 */
export const LETTER_WIDTH_SPREAD = 0.12;
/** Top against foot width (share of the width over the letter height). */
export const LETTER_TAPER_SPREAD = 0.18;
/**
 * A letter with one sample in the font (most capitals) has no second
 * shape to blend with: its proportions change this many times more.
 */
export const SINGLE_SAMPLE_SHAPE_BOOST = 2;
/** Middle of the letter moved up or down, foot and top kept (share of the height). */
export const LETTER_WAIST_SPREAD = 0.1;
/**
 * Letters written apart (print, Latin, code) are each put down by hand:
 * the gap before a letter wanders by up to this share of the letter size,
 * so the letters are not set at even steps like type.
 */
export const PRINT_GAP_SPREAD_EM = 0.015;
/** ...and each sits a little higher or lower on the line (share of the size). */
export const PRINT_BOUNCE_EM = 0.025;
/**
 * A letter of several strokes (the bar of «t», the dot of «i», the second
 * stroke of «к») never puts them in the same place twice: each further
 * stroke moves by up to this much (em) on its own.
 */
export const STROKE_SHIFT_EM = 0.03;

/**
 * The strokes after the first moved a little each, apart from the letter:
 * a pen lifted and put down again never lands on the same spot.
 */
export function shiftStrokes<
  T extends { points: readonly { x: number; y: number }[] },
>(strokes: readonly T[], key: string, unitsPerEm: number, amount: number): T[] {
  if (strokes.length < 2) return [...strokes];
  return strokes.map((stroke, index) => {
    if (index === 0) return stroke;
    const [dx = 0, dy = 0] = spread(`${key}:stroke:${index}`, 2);
    const reach = STROKE_SHIFT_EM * amount * unitsPerEm;
    return {
      ...stroke,
      points: stroke.points.map((point) => ({
        x: point.x + reach * dx,
        y: point.y + reach * dy,
      })),
    };
  });
}
/**
 * The baseline floats up and down along the line: smooth noise of two
 * scales (mm, largest shift either way). A long swell ...
 */
export const BASELINE_SWELL_MM = 0.45;
/** ... over about this run (mm), */
export const BASELINE_SWELL_LENGTH_MM = 55;
/** and a short ripple of a few letters. */
export const BASELINE_RIPPLE_MM = 0.12;
export const BASELINE_RIPPLE_LENGTH_MM = 14;
/** Largest tilt of a whole line (rise per mm of run). */
export const LINE_TILT = 0.01;
/**
 * A hand never starts every line on one vertical: the start of a line
 * wanders by up to this much (mm) to the right or left of the margin.
 */
export const LINE_START_SPREAD_MM = 2.4;
/** Over this run from the margin (mm) the start shift fades out. */
export const LINE_START_FADE_MM = 50;
/** Up/down shift of a whole line, so line gaps differ (mm). */
export const LINE_GAP_SPREAD_MM = 0.45;
/** Share of joins where the pen is lifted inside a long word ... */
export const PEN_LIFT_SHARE = 0.13;
/** ... and inside a short one (a hand rarely breaks «и», «что»). */
export const SHORT_WORD_PEN_LIFT_SHARE = 0.03;
/** A word with this many letters or more is a long one. */
export const PEN_LIFT_WORD_LETTERS = 5;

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
/**
 * A traced stroke as a pen draws it: the scan gives few points joined by
 * straight pieces, with small zigzags of the tracer between them, which a
 * plotter writes as a shaking hand. The line is drawn as a smooth curve
 * through the points (centripetal Catmull–Rom, which never loops between
 * close points), and the zigzags are evened out by a light running
 * average. The ends stay where they are, so joins and crossings meet.
 */
export function smoothTrace(points: readonly Point[]): Point[] {
  if (points.length < 3) return [...points];
  const curve: Point[] = [points[0]!];
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[Math.max(0, index - 1)]!;
    const p1 = points[index]!;
    const p2 = points[index + 1]!;
    const p3 = points[Math.min(points.length - 1, index + 2)]!;
    const knot = (a: Point, b: Point) =>
      Math.max(Math.sqrt(Math.hypot(b.xMm - a.xMm, b.yMm - a.yMm)), 1e-6);
    const t1 = knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    const lerp = (a: Point, b: Point, ta: number, tb: number, t: number) => {
      const span = tb - ta;
      if (span < 1e-9) return a;
      const u = (t - ta) / span;
      return {
        xMm: a.xMm + (b.xMm - a.xMm) * u,
        yMm: a.yMm + (b.yMm - a.yMm) * u,
      };
    };
    for (let step = 1; step <= TRACE_STEPS; step += 1) {
      const t = t1 + ((t2 - t1) * step) / TRACE_STEPS;
      const a1 = lerp(p0, p1, 0, t1, t);
      const a2 = lerp(p1, p2, t1, t2, t);
      const a3 = lerp(p2, p3, t2, t3, t);
      const b1 = lerp(a1, a2, 0, t2, t);
      const b2 = lerp(a2, a3, t1, t3, t);
      curve.push(lerp(b1, b2, t1, t2, t));
    }
  }
  let current = curve;
  for (let round = 0; round < TRACE_AVERAGE_ROUNDS; round += 1) {
    const next: Point[] = [current[0]!];
    for (let index = 1; index < current.length - 1; index += 1) {
      const a = current[index - 1]!;
      const b = current[index]!;
      const c = current[index + 1]!;
      next.push({
        xMm: (a.xMm + 2 * b.xMm + c.xMm) / 4,
        yMm: (a.yMm + 2 * b.yMm + c.yMm) / 4,
      });
    }
    next.push(current[current.length - 1]!);
    current = next;
  }
  return current;
}
/** Points of the curve between two traced points. */
const TRACE_STEPS = 4;
/** Rounds of the running average that even out the tracer's zigzags. */
const TRACE_AVERAGE_ROUNDS = 3;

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

/** Smooth noise in [-1, 1] at `t` (lattice steps), one value per step. */
const noiseLattice = new Map<string, number>();
function latticeValue(key: string, step: number): number {
  const id = `${key}:${step}`;
  let value = noiseLattice.get(id);
  if (value === undefined) {
    if (noiseLattice.size > 50_000) noiseLattice.clear();
    [value = 0] = spread(id, 1);
    noiseLattice.set(id, value);
  }
  return value;
}
export function smoothNoise(key: string, t: number): number {
  const step = Math.floor(t);
  const f = t - step;
  // smoothstep keeps the slope continuous at the lattice points
  const w = f * f * (3 - 2 * f);
  return latticeValue(key, step) * (1 - w) + latticeValue(key, step + 1) * w;
}

/**
 * Up/down drift of a line at `xMm` (mm, positive is down the sheet): the
 * baseline floats on smooth noise of two scales and the whole line tilts a
 * little. Scaled to the letter size against the 7 mm reference em.
 */
export function lineDriftMm(
  seed: string,
  pageNumber: number,
  baselineYMm: number,
  xMm: number,
  emMm: number,
): number {
  const key = `${seed}:line:${pageNumber}:${baselineYMm.toFixed(2)}`;
  const [tilt = 0] = spread(key, 1);
  const size = Math.min(1.5, Math.max(0.5, emMm / 7));
  return (
    size *
      (BASELINE_SWELL_MM *
        smoothNoise(`${key}:swell`, xMm / BASELINE_SWELL_LENGTH_MM) +
        BASELINE_RIPPLE_MM *
          smoothNoise(`${key}:ripple`, xMm / BASELINE_RIPPLE_LENGTH_MM)) +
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
 * Per-letter transform in font units: the letter takes proportions of its
 * own (width, taper, waist), is scaled, leant and shifted around its own
 * baseline point (`pivot`), and bent slowly so two copies of one letter
 * never coincide. There is no short wave along the
 * strokes: it makes every line waver back and forth like a shaking hand.
 */
export function letterVariation(
  key: string,
  unitsPerEm: number,
  /** Foot of the letter (its centre on its line). */
  pivot: { x: number; y: number },
  context: LetterContext = NEUTRAL_CONTEXT,
  /** The band of lowercase letters (font units): its top and its line. */
  band?: { top: number; baseline: number },
  /** How much more the proportions change (a letter with one sample). */
  shapeBoost = 1,
): (point: { x: number; y: number }) => { x: number; y: number } {
  const [scale = 0, shear = 0, rise = 0] = spread(key, 7);
  const [by = 0, bpy = 0, bdx = 0] = spread(`${key}:bend`, 3);
  const [width = 0, taper = 0, waist = 0] = spread(`${key}:shape`, 3);
  const baseline = band?.baseline ?? pivot.y;
  const height = Math.max(
    1,
    baseline - (band?.top ?? baseline - unitsPerEm / 2),
  );
  const kx = 1 + LETTER_WIDTH_SPREAD * shapeBoost * context.amount * width;
  const taperShare = LETTER_TAPER_SPREAD * shapeBoost * context.amount * taper;
  const waistUnits =
    LETTER_WAIST_SPREAD * shapeBoost * context.amount * waist * height;
  const amount = context.amount;
  const k = 1 + LETTER_SCALE_SPREAD * amount * scale + context.scaleBias;
  const s = LETTER_SHEAR_SPREAD * amount * shear + context.shearBias;
  const dy =
    (LETTER_RISE_SPREAD * amount * rise + (context.riseBias ?? 0)) * unitsPerEm;
  const bend = SHAPE_BEND_EM * amount * unitsPerEm;
  // a wave about one letter long, along a direction of its own
  const bendFrequencyY = (2 * Math.PI) / (unitsPerEm * (0.9 + 0.3 * by));
  return (point) => {
    // 0 on the line, 1 at the top of the lowercase band: tails below and
    // ascenders above keep their places
    const up = (baseline - point.y) / height;
    const along = Math.min(1, Math.max(0, up));
    const shaped = {
      x: pivot.x + (point.x - pivot.x) * kx * (1 + taperShare * (up - 0.5)),
      y: point.y - waistUnits * 4 * along * (1 - along),
    };
    const x = pivot.x + (shaped.x - pivot.x) * k;
    const y = pivot.y + (shaped.y - pivot.y) * k;
    return {
      x:
        x -
        s * (y - pivot.y) +
        bend * bdx * Math.sin(point.y * bendFrequencyY + bpy * Math.PI),
      y: y + dy,
    };
  };
}

/**
 * Whether the pen is lifted before this join (deterministic per letter):
 * a hand breaks long words now and then, short ones hardly ever.
 */
export function penLifted(
  seed: string,
  placementId: string,
  wordLength?: number,
): boolean {
  const [value = 0] = spread(`${seed}:lift:${placementId}`, 1);
  const share =
    wordLength === undefined || wordLength >= PEN_LIFT_WORD_LETTERS
      ? PEN_LIFT_SHARE
      : SHORT_WORD_PEN_LIFT_SHARE;
  return (value + 1) / 2 < share;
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
