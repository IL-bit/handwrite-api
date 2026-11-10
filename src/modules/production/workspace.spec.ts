import { createTestPlotterProfile } from '../../../test/fixtures/plotter-profile.js';
import { placePoint } from './workspace-placement.js';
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
