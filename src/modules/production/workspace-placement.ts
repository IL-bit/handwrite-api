import type { Point } from '../compiler/compilation.types.js';
import type { MediaFormat } from '../document-processing/paper-size.js';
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

/** Inverse of {@link placePoint}: machine point → point on the sheet. */
export function unplacePoint(
  point: Point,
  placement: MediaPlacement,
  axes: AxisDirections = POSITIVE_AXES,
): Point {
  const { paperWidthMm: width, paperHeightMm: height } = placement;
  const x = (point.xMm - placement.originXmm) / axes.x;
  const y = (point.yMm - placement.originYmm) / axes.y;
  switch (placement.rotationDegrees) {
    case 0:
      return { xMm: x, yMm: y };
    case 90:
      return { xMm: y, yMm: height - x };
    case 180:
      return { xMm: width - x, yMm: height - y };
    case 270:
      return { xMm: width - y, yMm: x };
  }
}

export interface SheetMarginsMm {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Strip of the sheet the pen cannot reach on each side (clamps, limited
 * travel, printable margin), measured from the sheet edges in the sheet
 * coordinate system. Document margins and these strips overlap — the
 * layout uses the larger of the two on every side, never their sum.
 * `null` when the sheet and the workspace do not overlap at all.
 */
export function plotterSheetMarginsMm(
  placement: MediaPlacement,
  workspace: RectangleMm,
  axes: AxisDirections = POSITIVE_AXES,
): SheetMarginsMm | null {
  const area = reachableRectangle(placement, workspace, axes);
  if (area === null) return null;
  const corners = [
    { xMm: area.minXmm, yMm: area.minYmm },
    { xMm: area.maxXmm, yMm: area.minYmm },
    { xMm: area.minXmm, yMm: area.maxYmm },
    { xMm: area.maxXmm, yMm: area.maxYmm },
  ].map((corner) => unplacePoint(corner, placement, axes));
  const xs = corners.map((corner) => corner.xMm);
  const ys = corners.map((corner) => corner.yMm);
  const ceil = (value: number) => Math.max(0, Math.ceil(value * 100) / 100);
  return {
    left: ceil(Math.min(...xs)),
    top: ceil(Math.min(...ys)),
    right: ceil(placement.paperWidthMm - Math.max(...xs)),
    bottom: ceil(placement.paperHeightMm - Math.max(...ys)),
  };
}

/** Human-readable axis convention shown in the manifest and the bot. */
export function describeAxisConvention(axes: AxisDirections): string {
  return `Оси: X${axes.x === 1 ? '+' : '−'} / Y${axes.y === 1 ? '+' : '−'}, ноль — верхний левый угол листа`;
}

function formatMm(value: number): string {
  return String(Math.round(value * 10) / 10).replace('.', ',');
}

/**
 * Operator line with the margins the layout actually uses on the sheet
 * (max of the document and the clamp strip on every side), plus where the
 * sheet sits on the machine, so a wrong `originXmm` is visible before print:
 * with `originXmm = 0` the clamp strip would be added to the Word margin.
 */
export function describeSheetMargins(
  document: SheetMarginsMm | null,
  placement: MediaPlacement | null,
  workspace: RectangleMm | null,
  axes: AxisDirections = POSITIVE_AXES,
): string[] {
  const plotter =
    placement === null || workspace === null
      ? null
      : plotterSheetMarginsMm(placement, workspace, axes);
  if (document === null && plotter === null) return [];
  const side = (name: keyof SheetMarginsMm) =>
    Math.max(document?.[name] ?? 0, plotter?.[name] ?? 0);
  const lines = [
    `Поля листа, мм: ↑ ${formatMm(side('top'))} · ← ${formatMm(side('left'))} · → ${formatMm(side('right'))} · ↓ ${formatMm(side('bottom'))}`,
    `  Word: ${document === null ? '—' : `↑ ${formatMm(document.top)} · ← ${formatMm(document.left)}`} · станок: ${plotter === null ? '—' : `↑ ${formatMm(plotter.top)} · ← ${formatMm(plotter.left)}`}`,
  ];
  if (placement !== null) {
    lines.push(
      `  Лист на станке: X ${formatMm(placement.originXmm)} / Y ${formatMm(placement.originYmm)} (ноль станка ↔ угол листа)`,
    );
  }
  return lines;
}

/**
 * Placement of the order media in a plotter profile. A placement may name the
 * media code (`NOTEBOOK_48`) or its format (`A4` / `A5`): the exact code wins,
 * so one `A5` placement serves A5 sheets and every notebook unless a
 * notebook needs its own.
 */
export function findMediaPlacement<
  T extends { mediaTypeCode: string; isVerified: boolean },
>(
  placements: readonly T[],
  mediaCode: string | null | undefined,
  mediaFormat: MediaFormat | null,
  verifiedOnly = false,
): T | undefined {
  const usable = verifiedOnly
    ? placements.filter((placement) => placement.isVerified)
    : placements;
  return (
    (mediaCode === null || mediaCode === undefined
      ? undefined
      : usable.find((placement) => placement.mediaTypeCode === mediaCode)) ??
    (mediaFormat === null
      ? undefined
      : usable.find((placement) => placement.mediaTypeCode === mediaFormat))
  );
}

/**
 * Word margins the layout used, from a compilation input snapshot: the first
 * section's margins, or zeros when the media ignores them (A5 / notebooks).
 */
export function documentMarginsFromSnapshot(
  snapshot: unknown,
): SheetMarginsMm | null {
  if (typeof snapshot !== 'object' || snapshot === null) return null;
  const geometry = (snapshot as { pageGeometry?: unknown }).pageGeometry;
  if (
    typeof geometry === 'object' &&
    geometry !== null &&
    (geometry as { ignoreDocumentMargins?: unknown }).ignoreDocumentMargins ===
      true
  ) {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  const paperSizes = (snapshot as { paperSizes?: unknown }).paperSizes;
  const first: unknown = Array.isArray(paperSizes) ? paperSizes[0] : null;
  if (typeof first !== 'object' || first === null) return null;
  const margins = (first as { marginsMm?: unknown }).marginsMm;
  if (typeof margins !== 'object' || margins === null) return null;
  const values = margins as Record<string, unknown>;
  const sides = ['top', 'right', 'bottom', 'left'] as const;
  if (
    sides.some(
      (name) =>
        typeof values[name] !== 'number' || !Number.isFinite(values[name]),
    )
  ) {
    return null;
  }
  return {
    top: values.top as number,
    right: values.right as number,
    bottom: values.bottom as number,
    left: values.left as number,
  };
}
