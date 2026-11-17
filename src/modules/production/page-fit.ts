import type { Point, ToolpathCommand } from '../compiler/compilation.types.js';
import type { MachineToolpathLayer, RectangleMm } from './production.types.js';
import { type AxisDirections, POSITIVE_AXES } from './workspace-placement.js';

/**
 * Largest automatic shift of a page's content, in mm. Clamps hide a strip
 * of the sheet (e.g. 22 mm at the top), while DOCX margins are often ~20 mm,
 * so the first line can land a millimetre or two under the clamp. Moving the
 * whole page by that much is invisible on handwriting; anything bigger is a
 * real layout problem and must stay an error.
 */
export const MAX_PAGE_SHIFT_MM = 10;

export interface PageShift {
  pageNumber: number;
  /** Machine-space offset applied to every pen position of the page. */
  dxMm: number;
  dyMm: number;
  /** Same offset on the sheet: X to the right, Y down. */
  sheetDxMm: number;
  sheetDyMm: number;
}

const EPSILON_MM = 0.001;

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Offset that moves [min, max] inside [areaMin, areaMax], or null if it does not fit. */
function axisShift(
  min: number,
  max: number,
  areaMin: number,
  areaMax: number,
): number | null {
  if (max - min > areaMax - areaMin + EPSILON_MM) return null;
  if (min < areaMin - EPSILON_MM) return areaMin - min;
  if (max > areaMax + EPSILON_MM) return areaMax - max;
  return 0;
}

function movePoints(layer: MachineToolpathLayer): Point[] {
  return layer.commands.flatMap((command) =>
    command.kind === 'MOVE_RAPID' || command.kind === 'MOVE_DRAW'
      ? [command.point]
      : [],
  );
}

/**
 * Per-page shift (same for every tool of the page, so layers stay aligned)
 * that brings all pen positions into the reachable area. Pages that already
 * fit get no entry; pages that cannot fit, or need more than
 * `maxShiftMm`, are left as they are so the workspace validation reports them.
 */
export function computePageShifts(
  layers: MachineToolpathLayer[],
  area: RectangleMm,
  axes: AxisDirections = POSITIVE_AXES,
  maxShiftMm = MAX_PAGE_SHIFT_MM,
): PageShift[] {
  const bounds = new Map<number, RectangleMm>();
  for (const layer of layers) {
    for (const point of movePoints(layer)) {
      const current = bounds.get(layer.pageNumber);
      bounds.set(
        layer.pageNumber,
        current === undefined
          ? {
              minXmm: point.xMm,
              maxXmm: point.xMm,
              minYmm: point.yMm,
              maxYmm: point.yMm,
            }
          : {
              minXmm: Math.min(current.minXmm, point.xMm),
              maxXmm: Math.max(current.maxXmm, point.xMm),
              minYmm: Math.min(current.minYmm, point.yMm),
              maxYmm: Math.max(current.maxYmm, point.yMm),
            },
      );
    }
  }
  const shifts: PageShift[] = [];
  for (const [pageNumber, box] of [...bounds].sort(([a], [b]) => a - b)) {
    const dx = axisShift(box.minXmm, box.maxXmm, area.minXmm, area.maxXmm);
    const dy = axisShift(box.minYmm, box.maxYmm, area.minYmm, area.maxYmm);
    if (dx === null || dy === null) continue;
    if (Math.abs(dx) > maxShiftMm || Math.abs(dy) > maxShiftMm) continue;
    if (dx === 0 && dy === 0) continue;
    shifts.push({
      pageNumber,
      dxMm: round(dx),
      dyMm: round(dy),
      sheetDxMm: round(dx * axes.x),
      sheetDyMm: round(dy * axes.y),
    });
  }
  return shifts;
}

function shiftCommand(
  command: ToolpathCommand,
  shift: PageShift,
): ToolpathCommand {
  if (command.kind !== 'MOVE_RAPID' && command.kind !== 'MOVE_DRAW') {
    return command;
  }
  return {
    ...command,
    point: {
      xMm: command.point.xMm + shift.dxMm,
      yMm: command.point.yMm + shift.dyMm,
    },
  };
}

/** Applies page shifts to machine-space layers. */
export function applyPageShifts(
  layers: MachineToolpathLayer[],
  shifts: PageShift[],
): MachineToolpathLayer[] {
  if (shifts.length === 0) return layers;
  const byPage = new Map(shifts.map((shift) => [shift.pageNumber, shift]));
  return layers.map((layer) => {
    const shift = byPage.get(layer.pageNumber);
    if (shift === undefined) return layer;
    return {
      ...layer,
      commands: layer.commands.map((command) => shiftCommand(command, shift)),
      expectedDrawPoints: layer.expectedDrawPoints.map((stroke) =>
        stroke.map((point) => ({
          xMm: point.xMm + shift.dxMm,
          yMm: point.yMm + shift.dyMm,
        })),
      ),
    };
  });
}

/** Admin-facing lines (Russian) describing automatic page shifts. */
export function describePageShifts(shifts: PageShift[]): string[] {
  return shifts.map((shift) => {
    const parts: string[] = [];
    if (shift.sheetDyMm !== 0) {
      parts.push(
        `${Math.abs(shift.sheetDyMm)} мм ${shift.sheetDyMm > 0 ? 'вниз' : 'вверх'}`,
      );
    }
    if (shift.sheetDxMm !== 0) {
      parts.push(
        `${Math.abs(shift.sheetDxMm)} мм ${shift.sheetDxMm > 0 ? 'вправо' : 'влево'}`,
      );
    }
    return `↕️ Страница ${shift.pageNumber}: текст сдвинут на ${parts.join(' и ')}, чтобы не заходить под зажимы.`;
  });
}
