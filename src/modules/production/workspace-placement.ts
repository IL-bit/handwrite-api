import type { Point } from '../compiler/compilation.types.js';
import type {
  MediaPlacement,
  PlotterProfileConfiguration,
  RectangleMm,
} from './production.types.js';

export type AxisDirections = Pick<
  PlotterProfileConfiguration['axisDirections'],
  'x' | 'y'
>;

/** Legacy convention: machine axes grow in the same direction as the sheet. */
export const POSITIVE_AXES: AxisDirections = { x: 1, y: 1 };

/**
 * Sheet → machine transform (single source of truth).
 *
 * The compiler emits points in the sheet coordinate system: origin in the
 * top-left corner, X to the right, Y down (as in the SVG preview). The point
 * is first rotated inside the sheet, then mapped to the machine:
 *
 *   X_mach = originX + axisDirections.x * p_rot.x
 *   Y_mach = originY + axisDirections.y * p_rot.y
 *
 * `origin` is the machine coordinate of the sheet's top-left corner as the
 * operator places it. For a plotter that only travels X+ / Y− the profile uses
 * `axisDirections = { x: 1, y: -1 }`: the top edge lies at `originY`, the
 * bottom edge at `originY − height`, and the text is neither mirrored nor
 * upside down (sheet "down" is machine Y−).
 */
export function placePoint(
  point: Point,
  placement: MediaPlacement,
  axes: AxisDirections = POSITIVE_AXES,
): Point {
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
  return {
    xMm: placement.originXmm + axes.x * x,
    yMm: placement.originYmm + axes.y * y,
  };
}

/** Sheet size after rotation, in the sheet coordinate system. */
export function placedSize(placement: MediaPlacement): {
  widthMm: number;
  heightMm: number;
} {
  const swapped =
    placement.rotationDegrees === 90 || placement.rotationDegrees === 270;
  return {
    widthMm: swapped ? placement.paperHeightMm : placement.paperWidthMm,
    heightMm: swapped ? placement.paperWidthMm : placement.paperHeightMm,
  };
}

/**
 * Machine-space rectangle covered by the placed sheet, shrunk by `insetMm`
 * on every side (use `printableMarginMm` to get the printable area).
 */
export function placedRectangle(
  placement: MediaPlacement,
  axes: AxisDirections = POSITIVE_AXES,
  insetMm = 0,
): RectangleMm {
  const { widthMm, heightMm } = placedSize(placement);
  const x1 = placement.originXmm + axes.x * insetMm;
  const x2 = placement.originXmm + axes.x * (widthMm - insetMm);
  const y1 = placement.originYmm + axes.y * insetMm;
  const y2 = placement.originYmm + axes.y * (heightMm - insetMm);
  return {
    minXmm: Math.min(x1, x2),
    maxXmm: Math.max(x1, x2),
    minYmm: Math.min(y1, y2),
    maxYmm: Math.max(y1, y2),
  };
}

/**
 * Part of the printable area the pen can actually reach: the sheet may hang
 * over the workspace edge (clamps / limited travel cut off a strip), only the
 * overlap is drawable. `null` when the sheet and the workspace do not overlap.
 */
export function reachableRectangle(
  placement: MediaPlacement,
  workspace: RectangleMm,
  axes: AxisDirections = POSITIVE_AXES,
): RectangleMm | null {
  const printable = placedRectangle(
    placement,
    axes,
    placement.printableMarginMm,
  );
  const area = {
    minXmm: Math.max(printable.minXmm, workspace.minXmm),
    maxXmm: Math.min(printable.maxXmm, workspace.maxXmm),
    minYmm: Math.max(printable.minYmm, workspace.minYmm),
    maxYmm: Math.min(printable.maxYmm, workspace.maxYmm),
  };
  return area.minXmm < area.maxXmm && area.minYmm < area.maxYmm ? area : null;
}

/** Human-readable axis convention shown in the manifest and the bot. */
export function describeAxisConvention(axes: AxisDirections): string {
  return `Оси: X${axes.x === 1 ? '+' : '−'} / Y${axes.y === 1 ? '+' : '−'}, ноль — верхний левый угол листа`;
}
