import type { LayoutPage, Point, Polyline } from '../compilation.types.js';

/** Least room (x-heights) between a tail and the ink of the line below. */
export const LINE_CLEARANCE_X_HEIGHTS = 0.12;
/** A tail is never shortened to less than this share of its depth. */
export const MIN_TAIL_SHARE = 0.4;
/** Shares tried, longest first. */
const TAIL_SHARES = [0.9, 0.8, 0.7, 0.6, 0.5, MIN_TAIL_SHARE];
/** Lines further apart than this (x-heights) cannot touch. */
const NEAR_LINES_X_HEIGHTS = 6;

interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function boxOf(lines: readonly (readonly Point[])[]): Box {
  const box = {
    minX: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };
  for (const line of lines)
    for (const point of line) {
      box.minX = Math.min(box.minX, point.xMm);
      box.maxX = Math.max(box.maxX, point.xMm);
      box.minY = Math.min(box.minY, point.yMm);
      box.maxY = Math.max(box.maxY, point.yMm);
    }
  return box;
}

function segmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  // crossing segments touch
  const cross = (p: Point, q: Point, r: Point) =>
    (q.xMm - p.xMm) * (r.yMm - p.yMm) - (q.yMm - p.yMm) * (r.xMm - p.xMm);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  const toSegment = (p: Point, s: Point, e: Point) => {
    const dx = e.xMm - s.xMm;
    const dy = e.yMm - s.yMm;
    const length = dx * dx + dy * dy;
    const t =
      length === 0
        ? 0
        : Math.max(
            0,
            Math.min(1, ((p.xMm - s.xMm) * dx + (p.yMm - s.yMm) * dy) / length),
          );
    return Math.hypot(p.xMm - s.xMm - t * dx, p.yMm - s.yMm - t * dy);
  };
  return Math.min(
    toSegment(a, c, d),
    toSegment(b, c, d),
    toSegment(c, a, b),
    toSegment(d, a, b),
  );
}

/** Least distance between two sets of polylines (0 when they cross). */
export function inkDistance(
  a: readonly (readonly Point[])[],
  b: readonly (readonly Point[])[],
): number {
  let best = Number.POSITIVE_INFINITY;
  for (const left of a)
    for (let i = 1; i < left.length; i += 1)
      for (const right of b)
        for (let j = 1; j < right.length; j += 1) {
          const distance = segmentDistance(
            left[i - 1]!,
            left[i]!,
            right[j - 1]!,
            right[j]!,
          );
          if (distance < best) best = distance;
          if (best === 0) return 0;
        }
  return best;
}

/** The part of `points` under the line pulled up to `share` of its depth. */
export function shortenTail(
  points: readonly Point[],
  baselineYMm: number,
  share: number,
): Point[] {
  return points.map((point) =>
    point.yMm > baselineYMm
      ? { xMm: point.xMm, yMm: baselineYMm + (point.yMm - baselineYMm) * share }
      : point,
  );
}

/** The part of `points` over the x-height pulled down to `share` of it. */
export function shortenHead(
  points: readonly Point[],
  topYMm: number,
  share: number,
): Point[] {
  return points.map((point) =>
    point.yMm < topYMm
      ? { xMm: point.xMm, yMm: topYMm - (topYMm - point.yMm) * share }
      : point,
  );
}

/**
 * Shortens the part of a letter (`own`, with its joins) beyond `pivot` —
 * under the line for a tail, over the x-height for a tall letter — as
 * little as keeps it `clearance` away from the ink of the other line.
 */
function keepClear(
  own: readonly Polyline[],
  other: readonly (readonly Point[])[],
  pivot: number,
  side: 'tail' | 'head',
  clearance: number,
): void {
  const box = boxOf(own.map((stroke) => stroke.points));
  if (
    side === 'tail'
      ? box.maxY <= pivot + clearance
      : box.minY >= pivot - clearance
  )
    return;
  const near = other.filter((line) => {
    const lineBox = boxOf([line]);
    return (
      lineBox.maxX >= box.minX - clearance &&
      lineBox.minX <= box.maxX + clearance &&
      (side === 'tail'
        ? lineBox.minY <= box.maxY + clearance
        : lineBox.maxY >= box.minY - clearance)
    );
  });
  if (near.length === 0) return;
  if (
    inkDistance(
      own.map((stroke) => stroke.points),
      near,
    ) >= clearance
  )
    return;
  const shorten = side === 'tail' ? shortenTail : shortenHead;
  let chosen = MIN_TAIL_SHARE;
  for (const share of TAIL_SHARES) {
    const moved = own.map((stroke) => shorten(stroke.points, pivot, share));
    if (inkDistance(moved, near) >= clearance) {
      chosen = share;
      break;
    }
  }
  for (const stroke of own)
    stroke.points = shorten(stroke.points, pivot, chosen);
}

/**
 * Letters that would run into the next line are kept short, as a hand does.
 *
 * A long tail («у», «д», «g») can reach down to the line below, and a tall
 * letter («в», «б») up to the line above. The writer sees the other line
 * and keeps the loop short there: first the part of the upper letter under
 * its line, then the part of the lower letter over its x-height — each with
 * the joins into and out of it — is pulled towards its line, as little as
 * keeps it clear of the other line's ink (never under 40% of its length).
 * Strokes are changed in place; `strokes` are all the pen lines of the page.
 */
export function clearLineTails(
  page: LayoutPage,
  strokes: readonly Polyline[],
  /** x-height and the writing line over the bottom of the em, in em. */
  body: { xHeightEm: number; lineEm: number },
): void {
  const byGlyph = new Map<string, Polyline[]>();
  for (const stroke of strokes) {
    const glyphId = stroke.sourceId.split(':').slice(0, 2).join(':');
    const list = byGlyph.get(glyphId);
    if (list === undefined) byGlyph.set(glyphId, [stroke]);
    else list.push(stroke);
  }
  const lines = new Map<number, LayoutPage['glyphs']>();
  for (const glyph of page.glyphs) {
    const key = Math.round(glyph.baselineYMm * 100) / 100;
    const line = lines.get(key);
    if (line === undefined) lines.set(key, [glyph]);
    else line.push(glyph);
  }
  const baselines = [...lines.keys()].sort((a, b) => a - b);
  for (let index = 0; index + 1 < baselines.length; index += 1) {
    const glyphs = lines.get(baselines[index]!)!;
    const below = lines.get(baselines[index + 1]!)!;
    const heightMm = glyphs[0]?.heightMm ?? 0;
    // the line the letters stand on, not the bottom of their em
    const baseline = baselines[index]! - body.lineEm * heightMm;
    const xHeightMm = body.xHeightEm * heightMm;
    if (
      xHeightMm <= 0 ||
      baselines[index + 1]! - baselines[index]! >
        NEAR_LINES_X_HEIGHTS * xHeightMm
    )
      continue;
    const clearance = LINE_CLEARANCE_X_HEIGHTS * xHeightMm;
    const lowerLine = baselines[index + 1]! - body.lineEm * heightMm;
    // the letter, the join into it and the join out of it
    const withJoins = (line: LayoutPage['glyphs'], at: number) => {
      const next = line[at + 1];
      return [
        ...(byGlyph.get(line[at]!.id) ?? []),
        ...(next === undefined
          ? []
          : (byGlyph.get(next.id) ?? []).filter((stroke) =>
              stroke.sourceId.endsWith(':connector'),
            )),
      ];
    };
    const inkOf = (line: LayoutPage['glyphs']) =>
      line.flatMap((glyph) =>
        (byGlyph.get(glyph.id) ?? []).map((stroke) => stroke.points),
      );
    // tails of the upper line first, then tall letters of the lower one
    const belowInk = inkOf(below);
    for (const at of glyphs.keys())
      keepClear(withJoins(glyphs, at), belowInk, baseline, 'tail', clearance);
    const aboveInk = inkOf(glyphs);
    for (const at of below.keys())
      keepClear(
        withJoins(below, at),
        aboveInk,
        lowerLine - xHeightMm,
        'head',
        clearance,
      );
  }
}
