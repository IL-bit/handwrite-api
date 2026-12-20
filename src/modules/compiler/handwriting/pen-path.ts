import type { Point } from '../compilation.types.js';

/**
 * A joined letter written as a hand writes it: in one movement, from where
 * the join brings the pen in to where the next join leaves.
 *
 * A traced letter comes in the pieces the tracer broke it into, in no
 * particular order: the stems of «ш» apart from the strokes between them,
 * the bowl of «а» apart from its tail. Written piece by piece, the plotter
 * lifts the pen for each of them and for every join, and the word falls
 * apart into print. A hand goes back up a stem it has just written («и»,
 * «ш», «т») and leaves the letter where the next one begins.
 *
 * The pieces are taken as a graph (their ends are its nodes) and walked
 * once from the entry to the exit; a piece that cannot be reached without
 * a lift is written again on the way back (a retrace), as long as the
 * retracing stays short. Pieces apart from the letter (the dots of «ё»,
 * the breve of «й») stay apart.
 */

export type PathStroke = { points: Point[]; closed: boolean };

export type PenPath = {
  /** The letter written in one movement. */
  path: Point[];
  /** Pieces the pen cannot reach without a lift (dots, a breve). */
  apart: PathStroke[];
  /** Length written twice to stay down (mm). */
  retraceMm: number;
};

type Edge = { points: Point[]; loop: boolean; a: number; b: number };

const dist = (a: Point, b: Point) => Math.hypot(a.xMm - b.xMm, a.yMm - b.yMm);

const length = (points: readonly Point[]) => {
  let total = 0;
  for (let index = 1; index < points.length; index += 1)
    total += dist(points[index - 1]!, points[index]!);
  return total;
};

const dedupe = (points: Point[]) =>
  points.filter(
    (point, index) => index === 0 || dist(point, points[index - 1]!) > 0,
  );

/** The point of a line nearest to `target`, with the segment it lies on. */
function nearestOn(
  points: readonly Point[],
  target: Point,
): { point: Point; segment: number; distance: number } | null {
  let best: { point: Point; segment: number; distance: number } | null = null;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const dx = b.xMm - a.xMm;
    const dy = b.yMm - a.yMm;
    const span = dx * dx + dy * dy;
    const t =
      span === 0
        ? 0
        : Math.max(
            0,
            Math.min(
              1,
              ((target.xMm - a.xMm) * dx + (target.yMm - a.yMm) * dy) / span,
            ),
          );
    const point = { xMm: a.xMm + dx * t, yMm: a.yMm + dy * t };
    const distance = dist(point, target);
    if (best === null || distance < best.distance)
      best = { point, segment: index, distance };
  }
  return best;
}

/**
 * Lines are cut where `target` lies on them (not at an end): the entry of
 * a join on the side of a bowl, the end of a stem on the stroke it meets.
 */
function cutAt(
  lines: PathStroke[],
  target: Point,
  snapMm: number,
): PathStroke[] {
  const result: PathStroke[] = [];
  let done = false;
  for (const line of lines) {
    if (done || line.points.length < 2) {
      result.push(line);
      continue;
    }
    if (
      !line.closed &&
      (dist(line.points[0]!, target) <= snapMm ||
        dist(line.points.at(-1)!, target) <= snapMm)
    ) {
      result.push(line);
      continue;
    }
    const near = nearestOn(line.points, target);
    if (near === null || near.distance > snapMm) {
      result.push(line);
      continue;
    }
    done = true;
    const head = dedupe([...line.points.slice(0, near.segment), near.point]);
    const tail = dedupe([near.point, ...line.points.slice(near.segment)]);
    if (line.closed) {
      // a loop is entered where the pen meets it and written round from there
      const ring = dedupe(
        dist(line.points[0]!, line.points.at(-1)!) <= snapMm
          ? [...tail, ...head.slice(1)]
          : [...tail, ...head.slice(1), near.point],
      );
      result.push({ points: ring, closed: true });
    } else {
      if (length(head) > 0) result.push({ points: head, closed: false });
      if (length(tail) > 0) result.push({ points: tail, closed: false });
    }
  }
  return result;
}

/** Best pairing of odd nodes by the shortest way between them. */
function pairing(
  odd: number[],
  far: number[][],
): { cost: number; pairs: [number, number][] } {
  if (odd.length === 0) return { cost: 0, pairs: [] };
  const [first, ...rest] = odd;
  let best = {
    cost: Number.POSITIVE_INFINITY,
    pairs: [] as [number, number][],
  };
  for (const [index, other] of rest.entries()) {
    const step = far[first!]![other]!;
    if (!Number.isFinite(step)) continue;
    const inner = pairing(
      rest.filter((_, at) => at !== index),
      far,
    );
    if (step + inner.cost < best.cost)
      best = {
        cost: step + inner.cost,
        pairs: [[first!, other], ...inner.pairs],
      };
  }
  return best;
}

/** Most odd nodes paired by trying every pairing (10 → 945 pairings). */
const MAX_ODD_NODES = 10;

export function penPath(
  strokes: readonly PathStroke[],
  start: Point | null,
  end: Point | null,
  options: { snapMm: number; maxRetraceMm: number },
): PenPath | null {
  const { snapMm, maxRetraceMm } = options;
  let lines: PathStroke[] = strokes
    .filter((stroke) => stroke.points.length >= 2)
    .map((stroke) => ({ points: [...stroke.points], closed: stroke.closed }));
  if (lines.length === 0) return null;
  // cut where the joins meet the letter and where one piece ends on another
  for (const target of [start, end])
    if (target !== null) lines = cutAt(lines, target, snapMm);
  for (let pass = 0; pass < 2; pass += 1) {
    const ends = lines
      .filter((line) => !line.closed)
      .flatMap((line) => [line.points[0]!, line.points.at(-1)!]);
    for (const point of ends) lines = cutAt(lines, point, snapMm);
  }
  // nodes: ends closer than the snap are one point of the letter
  const nodes: Point[] = [];
  const nodeOf = (point: Point) => {
    const found = nodes.findIndex((node) => dist(node, point) <= snapMm);
    if (found >= 0) return found;
    nodes.push(point);
    return nodes.length - 1;
  };
  const edges: Edge[] = lines.map((line) => ({
    points: line.points,
    loop: line.closed,
    a: nodeOf(line.points[0]!),
    b: line.closed ? nodeOf(line.points[0]!) : nodeOf(line.points.at(-1)!),
  }));
  const n = nodes.length;
  // shortest ways between nodes along the ink
  const far = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) =>
      i === j ? 0 : Number.POSITIVE_INFINITY,
    ),
  );
  const via = Array.from({ length: n }, () => Array<number>(n).fill(-1));
  for (const [index, edge] of edges.entries()) {
    if (edge.a === edge.b) continue;
    const span = length(edge.points);
    if (span < far[edge.a]![edge.b]!) {
      far[edge.a]![edge.b] = far[edge.b]![edge.a] = span;
      via[edge.a]![edge.b] = via[edge.b]![edge.a] = index;
    }
  }
  const next = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (via[i]![j]! >= 0 ? j : -1)),
  );
  for (let k = 0; k < n; k += 1)
    for (let i = 0; i < n; i += 1)
      for (let j = 0; j < n; j += 1)
        if (far[i]![k]! + far[k]![j]! < far[i]![j]!) {
          far[i]![j] = far[i]![k]! + far[k]![j]!;
          next[i]![j] = next[i]![k]!;
        }
  const nearestNode = (point: Point | null) => {
    if (point === null) return null;
    let best = -1;
    for (let index = 0; index < n; index += 1)
      if (
        dist(nodes[index]!, point) <= snapMm &&
        (best < 0 || dist(nodes[index]!, point) < dist(nodes[best]!, point))
      )
        best = index;
    return best < 0 ? null : best;
  };
  const startNode = nearestNode(start);
  const endNode = nearestNode(end);
  // the letter is the part the pen comes in on (or goes out from)
  const anchor =
    startNode ??
    endNode ??
    edges.reduce(
      (best, edge, index) =>
        length(edge.points) > length(edges[best]!.points) ? index : best,
      0,
    );
  const anchorNode = startNode ?? endNode ?? edges[anchor]!.a;
  const inLetter = (node: number) => Number.isFinite(far[anchorNode]![node]!);
  if (startNode !== null && endNode !== null && !inLetter(endNode)) return null;
  const main = edges.filter((edge) => inLetter(edge.a));
  const apart = edges
    .filter((edge) => !inLetter(edge.a))
    .map((edge) => ({ points: edge.points, closed: edge.loop }));
  const degree = Array<number>(n).fill(0);
  for (const edge of main) {
    degree[edge.a] = degree[edge.a]! + 1;
    degree[edge.b] = degree[edge.b]! + 1;
  }
  const letterNodes = [...Array(n).keys()].filter(inLetter);
  let minX = Number.POSITIVE_INFINITY;
  for (const node of letterNodes) minX = Math.min(minX, nodes[node]!.xMm);
  // where the pen may start and stop: a letter not joined is begun on its
  // left, as a hand begins it
  const starts = startNode !== null ? [startNode] : letterNodes;
  const ends = endNode !== null ? [endNode] : letterNodes;
  let best:
    | {
        s: number;
        t: number;
        cost: number;
        retrace: number;
        pairs: [number, number][];
      }
    | undefined;
  for (const s of starts)
    for (const t of ends) {
      const odd = letterNodes.filter((node) => {
        let parity = degree[node]! % 2;
        if (s !== t && (node === s || node === t)) parity ^= 1;
        return parity === 1;
      });
      if (odd.length > MAX_ODD_NODES) return null;
      const matched = pairing(odd, far);
      if (!Number.isFinite(matched.cost)) continue;
      const cost =
        matched.cost +
        (startNode === null ? 0.5 * (nodes[s]!.xMm - minX) : 0) +
        (endNode === null ? 0.25 * Math.max(0, minX - nodes[t]!.xMm) : 0);
      if (best === undefined || cost < best.cost)
        best = { s, t, cost, retrace: matched.cost, pairs: matched.pairs };
    }
  if (best === undefined || best.retrace > maxRetraceMm) return null;
  // the pieces written twice
  const walkEdges: Edge[] = [...main];
  for (const [from, to] of best.pairs) {
    let at = from;
    while (at !== to) {
      const step = next[at]![to]!;
      walkEdges.push(edges[via[at]![step]!]!);
      at = step;
    }
  }
  // Hierholzer: one walk over every piece, from s to t; at a junction the
  // pen goes on along the piece that turns least
  const incident: number[][] = Array.from({ length: n }, () => []);
  for (const [index, edge] of walkEdges.entries()) {
    incident[edge.a]!.push(index);
    if (edge.b !== edge.a) incident[edge.b]!.push(index);
  }
  const used = Array<boolean>(walkEdges.length).fill(false);
  const oriented = (index: number, from: number): Point[] => {
    const edge = walkEdges[index]!;
    if (edge.loop || edge.a === from) return edge.points;
    return [...edge.points].reverse();
  };
  const heading = (points: readonly Point[], atEnd: boolean) => {
    const a = atEnd ? points[Math.max(0, points.length - 3)]! : points[0]!;
    const b = atEnd ? points.at(-1)! : points[Math.min(points.length - 1, 2)]!;
    const span = dist(a, b);
    return span === 0
      ? { x: 0, y: 0 }
      : { x: (b.xMm - a.xMm) / span, y: (b.yMm - a.yMm) / span };
  };
  const stack: { node: number; edge: number; dir: { x: number; y: number } }[] =
    [{ node: best.s, edge: -1, dir: { x: 0, y: 0 } }];
  const circuit: { node: number; edge: number }[] = [];
  while (stack.length > 0) {
    const top = stack.at(-1)!;
    let choice = -1;
    let choiceScore = Number.POSITIVE_INFINITY;
    for (const index of incident[top.node]!) {
      if (used[index]) continue;
      const way = heading(oriented(index, top.node), false);
      // a straight continuation first, a turn back last
      const score = -(way.x * top.dir.x + way.y * top.dir.y);
      if (score < choiceScore) {
        choice = index;
        choiceScore = score;
      }
    }
    if (choice < 0) {
      circuit.push({ node: top.node, edge: top.edge });
      stack.pop();
      continue;
    }
    used[choice] = true;
    const edge = walkEdges[choice]!;
    const to = edge.loop ? top.node : edge.a === top.node ? edge.b : edge.a;
    stack.push({
      node: to,
      edge: choice,
      dir: heading(oriented(choice, top.node), true),
    });
  }
  circuit.reverse();
  const path: Point[] = [];
  let at = circuit[0]!.node;
  for (const step of circuit.slice(1)) {
    const points = oriented(step.edge, at);
    if (path.length > 0 && dist(path.at(-1)!, points[0]!) === 0)
      path.push(...points.slice(1));
    else path.push(...points);
    at = step.node;
  }
  if (path.length < 2) return null;
  if (start !== null && dist(path[0]!, start) > 0) path.unshift(start);
  if (end !== null && dist(path.at(-1)!, end) > 0) path.push(end);
  return { path, apart, retraceMm: best.retrace };
}
