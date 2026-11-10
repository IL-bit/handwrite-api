import type { Point } from '../compiler/compilation.types.js';
import type { MediaPlacement } from './production.types.js';

export function placePoint(point: Point, placement: MediaPlacement): Point {
  const { paperWidthMm: width, paperHeightMm: height } = placement;
  let x: number;
  let y: number;
  switch (placement.rotationDegrees) {
    case 0:
      x = point.xMm;
      y = point.yMm;
      break;
    case 90:
      x = height - point.yMm;
      y = point.xMm;
      break;
    case 180:
      x = width - point.xMm;
      y = height - point.yMm;
      break;
    case 270:
      x = point.yMm;
      y = width - point.xMm;
      break;
  }
  return { xMm: placement.originXmm + x, yMm: placement.originYmm + y };
}
