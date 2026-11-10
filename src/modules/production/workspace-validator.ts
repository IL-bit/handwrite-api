import { Injectable } from '@nestjs/common';
import type { Point } from '../compiler/compilation.types.js';
import type {
  MediaPlacement,
  PlotterProfileConfiguration,
  RectangleMm,
} from './production.types.js';

const TOLERANCE_MM = 0.001;

function inside(point: Point, rectangle: RectangleMm): boolean {
  return (
    point.xMm >= rectangle.minXmm - TOLERANCE_MM &&
    point.xMm <= rectangle.maxXmm + TOLERANCE_MM &&
    point.yMm >= rectangle.minYmm - TOLERANCE_MM &&
    point.yMm <= rectangle.maxYmm + TOLERANCE_MM
  );
}

function orientation(a: Point, b: Point, c: Point): number {
  return (b.xMm - a.xMm) * (c.yMm - a.yMm) - (b.yMm - a.yMm) * (c.xMm - a.xMm);
}

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  const onSegment = (start: Point, point: Point, end: Point) =>
    point.xMm >= Math.min(start.xMm, end.xMm) - TOLERANCE_MM &&
    point.xMm <= Math.max(start.xMm, end.xMm) + TOLERANCE_MM &&
    point.yMm >= Math.min(start.yMm, end.yMm) - TOLERANCE_MM &&
    point.yMm <= Math.max(start.yMm, end.yMm) + TOLERANCE_MM;
  if (Math.abs(o1) <= TOLERANCE_MM && onSegment(a, c, b)) return true;
  if (Math.abs(o2) <= TOLERANCE_MM && onSegment(a, d, b)) return true;
  if (Math.abs(o3) <= TOLERANCE_MM && onSegment(c, a, d)) return true;
  if (Math.abs(o4) <= TOLERANCE_MM && onSegment(c, b, d)) return true;
  return (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  );
}

function intersectsRectangle(
  start: Point,
  end: Point,
  rectangle: RectangleMm,
): boolean {
  if (inside(start, rectangle) || inside(end, rectangle)) return true;
  const topLeft = { xMm: rectangle.minXmm, yMm: rectangle.minYmm };
  const topRight = { xMm: rectangle.maxXmm, yMm: rectangle.minYmm };
  const bottomRight = { xMm: rectangle.maxXmm, yMm: rectangle.maxYmm };
  const bottomLeft = { xMm: rectangle.minXmm, yMm: rectangle.maxYmm };
  return [
    [topLeft, topRight],
    [topRight, bottomRight],
    [bottomRight, bottomLeft],
    [bottomLeft, topLeft],
  ].some(([first, second]) =>
    segmentsIntersect(start, end, first as Point, second as Point),
  );
}

@Injectable()
export class WorkspaceValidator {
  validatePlacement(
    placement: MediaPlacement,
    profile: PlotterProfileConfiguration,
  ): void {
    if (!placement.isVerified) throw new Error('UNVERIFIED_MEDIA_PLACEMENT');
    const width =
      placement.rotationDegrees === 90 || placement.rotationDegrees === 270
        ? placement.paperHeightMm
        : placement.paperWidthMm;
    const height =
      placement.rotationDegrees === 90 || placement.rotationDegrees === 270
        ? placement.paperWidthMm
        : placement.paperHeightMm;
    const corners: Point[] = [
      { xMm: placement.originXmm, yMm: placement.originYmm },
      { xMm: placement.originXmm + width, yMm: placement.originYmm },
      { xMm: placement.originXmm + width, yMm: placement.originYmm + height },
      { xMm: placement.originXmm, yMm: placement.originYmm + height },
    ];
    if (corners.some((corner) => !inside(corner, profile.workspace))) {
      throw new Error('WORKSPACE_OUT_OF_BOUNDS');
    }
  }

  validatePath(
    points: Point[],
    profile: PlotterProfileConfiguration,
    placement: MediaPlacement,
  ): void {
    const forbidden = [
      ...profile.forbiddenZones,
      ...placement.clampForbiddenZones,
    ];
    const placedWidth =
      placement.rotationDegrees === 90 || placement.rotationDegrees === 270
        ? placement.paperHeightMm
        : placement.paperWidthMm;
    const placedHeight =
      placement.rotationDegrees === 90 || placement.rotationDegrees === 270
        ? placement.paperWidthMm
        : placement.paperHeightMm;
    const printable: RectangleMm = {
      minXmm: placement.originXmm + placement.printableMarginMm,
      maxXmm: placement.originXmm + placedWidth - placement.printableMarginMm,
      minYmm: placement.originYmm + placement.printableMarginMm,
      maxYmm: placement.originYmm + placedHeight - placement.printableMarginMm,
    };
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index];
      if (
        point === undefined ||
        !Number.isFinite(point.xMm) ||
        !Number.isFinite(point.yMm) ||
        !inside(point, profile.workspace) ||
        !inside(point, printable)
      ) {
        throw new Error('WORKSPACE_OUT_OF_BOUNDS');
      }
      if (forbidden.some((zone) => inside(point, zone))) {
        throw new Error('FORBIDDEN_ZONE_INTERSECTION');
      }
      const previous = points[index - 1];
      if (
        previous !== undefined &&
        forbidden.some((zone) => intersectsRectangle(previous, point, zone))
      ) {
        throw new Error('FORBIDDEN_ZONE_INTERSECTION');
      }
    }
  }
}
