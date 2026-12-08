import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import type { Point, Polyline, StrokeGroup } from '../compilation.types.js';

export function distance(left: Point, right: Point): number {
  return Math.hypot(right.xMm - left.xMm, right.yMm - left.yMm);
}

export function strokeLength(stroke: Polyline): number {
  let total = 0;
  for (let index = 1; index < stroke.points.length; index += 1) {
    const previous = stroke.points[index - 1];
    const current = stroke.points[index];
    if (previous === undefined || current === undefined) {
      throw new CompilationError('INVALID_GEOMETRY');
    }
    total += distance(previous, current);
  }
  return total;
}

export function idleDistance(groups: StrokeGroup[]): number {
  let total = 0;
  let current: Point | null = null;
  let pageNumber: number | null = null;
  for (const group of groups) {
    if (group.pageNumber !== pageNumber) {
      pageNumber = group.pageNumber;
      current = null;
    }
    for (const stroke of group.strokes) {
      const start = stroke.points[0];
      const end = stroke.points.at(-1);
      if (start === undefined || end === undefined) {
        throw new CompilationError('INVALID_GEOMETRY');
      }
      if (current !== null) total += distance(current, start);
      current = end;
    }
  }
  return total;
}

function reversed(stroke: Polyline): Polyline {
  return { ...stroke, points: [...stroke.points].reverse() };
}

export interface OptimizationResult {
  groups: StrokeGroup[];
  idleBeforeMm: number;
  idleAfterMm: number;
  operations: number;
}

@Injectable()
export class PathOptimizer {
  optimize(groups: StrokeGroup[], operationBudget: number): OptimizationResult {
    const baseline = groups.map((group) => ({
      ...group,
      strokes: [...group.strokes],
    }));
    const idleBeforeMm = idleDistance(baseline);
    let operations = 0;
    const optimized = baseline.map((group) => {
      if (group.strokes.length <= 1) return group;
      const route: Polyline[] = [];
      let current = group.strokes[0]?.points[0];
      // Handwriting is written as a hand writes it: in its own order, letter
      // by letter. Only a stroke whose direction does not matter is turned
      // round when that lands the pen closer. Pictures between pieces of
      // text are drawn in the shortest order.
      let index = 0;
      while (index < group.strokes.length) {
        const stroke = group.strokes[index]!;
        if (stroke.written === true) {
          const start = stroke.points[0];
          const end = stroke.points.at(-1);
          if (start === undefined || end === undefined)
            throw new CompilationError('INVALID_GEOMETRY');
          operations += 1;
          const flip =
            stroke.reversible &&
            current !== undefined &&
            distance(current, end) < distance(current, start) - 1e-12;
          const placed = flip ? reversed(stroke) : stroke;
          route.push(placed);
          current = placed.points.at(-1);
          index += 1;
          continue;
        }
        let stop = index;
        while (
          stop < group.strokes.length &&
          group.strokes[stop]!.written !== true
        )
          stop += 1;
        const drawn = this.shortestOrder(
          group.strokes.slice(index, stop),
          current,
          operationBudget - operations,
        );
        operations += drawn.operations;
        route.push(...drawn.route);
        current = route.at(-1)?.points.at(-1) ?? current;
        index = stop;
      }
      return { ...group, strokes: route };
    });
    const idleAfterMm = idleDistance(optimized);
    if (idleAfterMm > idleBeforeMm + 1e-9) {
      return {
        groups: baseline,
        idleBeforeMm,
        idleAfterMm: idleBeforeMm,
        operations,
      };
    }
    this.assertGeometryPreserved(baseline, optimized);
    return { groups: optimized, idleBeforeMm, idleAfterMm, operations };
  }

  /** Greedy nearest-next order of free strokes (a picture's lines). */
  private shortestOrder(
    strokes: Polyline[],
    from: Point | undefined,
    operationBudget: number,
  ): { route: Polyline[]; operations: number } {
    let operations = 0;
    const remaining = [...strokes];
    const route: Polyline[] = [];
    let current = from ?? remaining[0]?.points[0];
    while (remaining.length > 0) {
      if (current === undefined || operations >= operationBudget) {
        route.push(...remaining);
        break;
      }
      let bestIndex = 0;
      let bestReverse = false;
      let bestDistance = Number.POSITIVE_INFINITY;
      let bestId = '';
      for (const [index, stroke] of remaining.entries()) {
        const start = stroke.points[0];
        const end = stroke.points.at(-1);
        if (start === undefined || end === undefined) {
          throw new CompilationError('INVALID_GEOMETRY');
        }
        operations += 1;
        const forwardDistance = distance(current, start);
        const reverseDistance = stroke.reversible
          ? distance(current, end)
          : Number.POSITIVE_INFINITY;
        const candidateReverse = reverseDistance < forwardDistance;
        const candidateDistance = Math.min(forwardDistance, reverseDistance);
        if (
          candidateDistance < bestDistance - 1e-12 ||
          (Math.abs(candidateDistance - bestDistance) <= 1e-12 &&
            (bestId === '' || stroke.sourceId.localeCompare(bestId) < 0))
        ) {
          bestIndex = index;
          bestReverse = candidateReverse;
          bestDistance = candidateDistance;
          bestId = stroke.sourceId;
        }
        if (operations >= operationBudget) break;
      }
      const selected = remaining.splice(bestIndex, 1)[0];
      if (selected === undefined)
        throw new CompilationError('OPTIMIZER_FAILED');
      const placed = bestReverse ? reversed(selected) : selected;
      route.push(placed);
      current = placed.points.at(-1);
    }
    return { route, operations };
  }

  private assertGeometryPreserved(
    before: StrokeGroup[],
    after: StrokeGroup[],
  ): void {
    const fingerprints = (groups: StrokeGroup[]) =>
      groups
        .flatMap((group) => group.strokes)
        .map((stroke) => {
          const forward = stroke.points
            .map((point) => `${point.xMm}:${point.yMm}`)
            .join('|');
          const reverse = [...stroke.points]
            .reverse()
            .map((point) => `${point.xMm}:${point.yMm}`)
            .join('|');
          return `${stroke.sourceId}:${forward < reverse ? forward : reverse}`;
        })
        .sort();
    if (
      JSON.stringify(fingerprints(before)) !==
      JSON.stringify(fingerprints(after))
    ) {
      throw new CompilationError('OPTIMIZER_GEOMETRY_CHANGED');
    }
    const drawBefore = before
      .flatMap((group) => group.strokes)
      .reduce((sum, stroke) => sum + strokeLength(stroke), 0);
    const drawAfter = after
      .flatMap((group) => group.strokes)
      .reduce((sum, stroke) => sum + strokeLength(stroke), 0);
    if (Math.abs(drawBefore - drawAfter) > 1e-7) {
      throw new CompilationError('OPTIMIZER_DRAW_DISTANCE_CHANGED');
    }
  }
}
