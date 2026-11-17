import {
  createNegativeYPlotterProfile,
  createTestPlotterProfile,
} from '../../../test/fixtures/plotter-profile.js';
import { placePoint, placedRectangle } from './workspace-placement.js';
import { WorkspaceValidator } from './workspace-validator.js';

describe('workspace placement and validation', () => {
  const validator = new WorkspaceValidator();

  it('transforms all supported rotations deterministically', () => {
    const placement = createTestPlotterProfile().supportedMediaPlacements[0]!;
    expect(placePoint({ xMm: 10, yMm: 20 }, placement)).toEqual({
      xMm: 10,
      yMm: 20,
    });
    expect(
      placePoint({ xMm: 10, yMm: 20 }, { ...placement, rotationDegrees: 90 }),
    ).toEqual({ xMm: 277, yMm: 10 });
    expect(
      placePoint({ xMm: 10, yMm: 20 }, { ...placement, rotationDegrees: 180 }),
    ).toEqual({ xMm: 200, yMm: 277 });
    expect(
      placePoint({ xMm: 10, yMm: 20 }, { ...placement, rotationDegrees: 270 }),
    ).toEqual({ xMm: 20, yMm: 200 });
  });

  it('rejects non-finite, out-of-bounds and forbidden segment geometry', () => {
    const profile = createTestPlotterProfile();
    const placement = profile.supportedMediaPlacements[0]!;
    profile.forbiddenZones = [
      { minXmm: 40, maxXmm: 60, minYmm: 40, maxYmm: 60 },
    ];
    expect(() =>
      validator.validatePath(
        [
          { xMm: 10, yMm: 50 },
          { xMm: 90, yMm: 50 },
        ],
        profile,
        placement,
      ),
    ).toThrow('FORBIDDEN_ZONE_INTERSECTION');
    expect(() =>
      validator.validatePath([{ xMm: Number.NaN, yMm: 1 }], profile, placement),
    ).toThrow('WORKSPACE_OUT_OF_BOUNDS');
  });

  it('keeps bounded finite page points finite for every rotation', () => {
    const placement = createTestPlotterProfile().supportedMediaPlacements[0]!;
    let seed = 7;
    const random = () => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    for (const rotationDegrees of [0, 90, 180, 270] as const) {
      for (let index = 0; index < 250; index += 1) {
        const point = placePoint(
          {
            xMm: random() * placement.paperWidthMm,
            yMm: random() * placement.paperHeightMm,
          },
          { ...placement, rotationDegrees },
        );
        expect(Number.isFinite(point.xMm)).toBe(true);
        expect(Number.isFinite(point.yMm)).toBe(true);
      }
    }
  });
});

describe('sheet → machine transform with axis directions (X+ / Y−)', () => {
  const validator = new WorkspaceValidator();
  const axes = { x: 1, y: -1 } as const;
  const placement = {
    ...createTestPlotterProfile().supportedMediaPlacements[0]!,
    originXmm: 5,
    originYmm: 0,
  };

  it('maps sheet points (Y down) to machine Y− without mirroring', () => {
    expect(placePoint({ xMm: 10, yMm: 20 }, placement, axes)).toEqual({
      xMm: 15,
      yMm: -20,
    });
    expect(placePoint({ xMm: 210, yMm: 297 }, placement, axes)).toEqual({
      xMm: 215,
      yMm: -297,
    });
    // Reading order is preserved: a point further right on the sheet is
    // further X+, a point lower on the sheet is further Y−.
    const left = placePoint({ xMm: 10, yMm: 20 }, placement, axes);
    const right = placePoint({ xMm: 50, yMm: 20 }, placement, axes);
    const lower = placePoint({ xMm: 10, yMm: 80 }, placement, axes);
    expect(right.xMm).toBeGreaterThan(left.xMm);
    expect(lower.yMm).toBeLessThan(left.yMm);
  });

  it('applies rotations before the axis directions', () => {
    const point = { xMm: 10, yMm: 20 };
    expect(
      placePoint(point, { ...placement, rotationDegrees: 90 }, axes),
    ).toEqual({ xMm: 282, yMm: -10 });
    expect(
      placePoint(point, { ...placement, rotationDegrees: 180 }, axes),
    ).toEqual({ xMm: 205, yMm: -277 });
    expect(
      placePoint(point, { ...placement, rotationDegrees: 270 }, axes),
    ).toEqual({ xMm: 25, yMm: -200 });
  });

  it('keeps the legacy Y+ geometry unchanged', () => {
    expect(placePoint({ xMm: 10, yMm: 20 }, placement)).toEqual(
      placePoint({ xMm: 10, yMm: 20 }, placement, { x: 1, y: 1 }),
    );
    expect(placePoint({ xMm: 10, yMm: 20 }, placement)).toEqual({
      xMm: 15,
      yMm: 20,
    });
  });

  it('builds the sheet rectangle in the direction of the axes', () => {
    expect(placedRectangle(placement, axes)).toEqual({
      minXmm: 5,
      maxXmm: 215,
      minYmm: -297,
      maxYmm: 0,
    });
    expect(placedRectangle(placement, axes, 5)).toEqual({
      minXmm: 10,
      maxXmm: 210,
      minYmm: -292,
      maxYmm: -5,
    });
  });

  it('accepts an A4 placement in X[0..300] Y[−420..0] only with y = −1', () => {
    const profile = createNegativeYPlotterProfile();
    const negativePlacement = profile.supportedMediaPlacements[0]!;
    expect(() =>
      validator.validatePlacement(negativePlacement, profile),
    ).not.toThrow();
    expect(() =>
      validator.validatePlacement(negativePlacement, {
        ...profile,
        axisDirections: { x: 1, y: 1, z: 1 },
      }),
    ).toThrow('WORKSPACE_OUT_OF_BOUNDS');
  });

  it('checks the printable area and clamp zones in the negative Y region', () => {
    const profile = createNegativeYPlotterProfile();
    const negativePlacement = {
      ...profile.supportedMediaPlacements[0]!,
      clampForbiddenZones: [
        { minXmm: 100, maxXmm: 120, minYmm: -60, maxYmm: -40 },
      ],
    };
    const inside = placePoint({ xMm: 20, yMm: 30 }, negativePlacement, axes);
    expect(() =>
      validator.validatePath([inside], profile, negativePlacement),
    ).not.toThrow();
    // Above the sheet top edge (Y > 0) and inside the top margin.
    expect(() =>
      validator.validatePath(
        [{ xMm: 20, yMm: -2 }],
        profile,
        negativePlacement,
      ),
    ).toThrow('WORKSPACE_OUT_OF_BOUNDS');
    expect(() =>
      validator.validatePath(
        [
          { xMm: 50, yMm: -50 },
          { xMm: 150, yMm: -50 },
        ],
        profile,
        negativePlacement,
      ),
    ).toThrow('FORBIDDEN_ZONE_INTERSECTION');
  });
});
