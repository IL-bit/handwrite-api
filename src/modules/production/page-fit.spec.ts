import type { ToolpathCommand } from '../compiler/compilation.types.js';
import {
  applyPageShifts,
  computePageShifts,
  describePageShifts,
} from './page-fit.js';
import type {
  MachineToolpathLayer,
  MediaPlacement,
  RectangleMm,
} from './production.types.js';
import { placePoint, reachableRectangle } from './workspace-placement.js';

/** Real HW_PLOTTER_1 setup: clamps cut 15 mm on the left, 22 mm on top. */
const placement: MediaPlacement = {
  mediaTypeCode: 'A4_SHEETS',
  paperWidthMm: 210,
  paperHeightMm: 297,
  orientation: 'PORTRAIT',
  originXmm: -15,
  originYmm: 22,
  rotationDegrees: 0,
  printableMarginMm: 5,
  clampForbiddenZones: [],
  isVerified: true,
};
const axes = { x: 1, y: -1 } as const;
const workspace: RectangleMm = {
  minXmm: 0,
  maxXmm: 195,
  minYmm: -278,
  maxYmm: 0,
};

/** One stroke per sheet point, placed into machine space. */
function layer(
  pageNumber: number,
  sheetPoints: Array<[number, number]>,
): MachineToolpathLayer {
  const commands: ToolpathCommand[] = [];
  const strokes = sheetPoints.map(([xMm, yMm], index) => {
    const start = placePoint({ xMm, yMm }, placement, axes);
    const end = placePoint({ xMm: xMm + 3, yMm }, placement, axes);
    commands.push(
      { kind: 'MOVE_RAPID', pageNumber, toolId: 'tool', point: start },
      { kind: 'PEN_DOWN', pageNumber, toolId: 'tool' },
      {
        kind: 'MOVE_DRAW',
        pageNumber,
        toolId: 'tool',
        sourceId: `s-${index}`,
        point: end,
      },
      { kind: 'PEN_UP', pageNumber, toolId: 'tool' },
    );
    return [start, end];
  });
  return { pageNumber, toolId: 'tool', commands, expectedDrawPoints: strokes };
}

describe('page fit into the reachable area', () => {
  const area = reachableRectangle(placement, workspace, axes)!;

  it('uses the reachable area X[0..190] Y[-270..0] of the real profile', () => {
    expect(area).toEqual({ minXmm: 0, maxXmm: 190, minYmm: -270, maxYmm: 0 });
  });

  it('moves a first line that sits 1 mm under the top clamp down by 1 mm', () => {
    // Sheet Y 20.999 → machine Y +1.001 (the reported WORKSPACE_OUT_OF_BOUNDS).
    const layers = [
      layer(1, [
        [30.367, 20.999],
        [30, 250],
      ]),
    ];

    const shifts = computePageShifts(layers, area, axes);

    expect(shifts).toEqual([
      {
        pageNumber: 1,
        dxMm: 0,
        dyMm: -1.001,
        sheetDxMm: 0,
        sheetDyMm: 1.001,
      },
    ]);
    const shifted = applyPageShifts(layers, shifts);
    const points = shifted[0]!.commands.flatMap((command) =>
      command.kind === 'MOVE_RAPID' || command.kind === 'MOVE_DRAW'
        ? [command.point]
        : [],
    );
    expect(Math.max(...points.map((point) => point.yMm))).toBeCloseTo(0, 6);
    expect(shifted[0]!.expectedDrawPoints[0]![0]!.yMm).toBeCloseTo(0, 6);
    expect(describePageShifts(shifts)).toEqual([
      '↕️ Страница 1: текст сдвинут на 1.001 мм вниз, чтобы не заходить под зажимы.',
    ]);
  });

  it('leaves pages that already fit untouched', () => {
    const layers = [layer(1, [[40, 30]])];

    expect(computePageShifts(layers, area, axes)).toEqual([]);
    expect(applyPageShifts(layers, [])).toBe(layers);
  });

  it('applies one shift to every tool layer of the same page', () => {
    const layers = [
      layer(1, [[40, 21]]),
      { ...layer(1, [[40, 200]]), toolId: 'red' },
    ];

    const shifts = computePageShifts(layers, area, axes);

    expect(shifts).toHaveLength(1);
    expect(shifts[0]!.sheetDyMm).toBe(1);
  });

  it('does not shift more than the safety limit', () => {
    const layers = [layer(1, [[40, 5]])];

    expect(computePageShifts(layers, area, axes)).toEqual([]);
  });

  it('does not shift content that is taller than the reachable area', () => {
    const layers = [
      layer(1, [
        [40, 21],
        [40, 296],
      ]),
    ];

    expect(computePageShifts(layers, area, axes)).toEqual([]);
  });
});
