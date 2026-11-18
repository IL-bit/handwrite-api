import { effectiveMarginsMm } from '../compiler/layout/page-layout.engine.js';
import type { MediaPlacement } from './production.types.js';
import {
  describeSheetMargins,
  documentMarginsFromSnapshot,
  findMediaPlacement,
  placePoint,
  plotterSheetMarginsMm,
  unplacePoint,
} from './workspace-placement.js';

/** HW_PLOTTER_1: clamps cut 15 mm on the left and 22 mm on top, X+ / Y−. */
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
const workspace = { minXmm: 0, maxXmm: 195, minYmm: -278, maxYmm: 0 };

describe('plotter sheet margins', () => {
  it('measures the unreachable strip on every side of the sheet', () => {
    expect(plotterSheetMarginsMm(placement, workspace, axes)).toEqual({
      top: 22,
      right: 5,
      bottom: 5,
      left: 15,
    });
  });

  it('inverts the sheet → machine transform for every rotation', () => {
    for (const rotationDegrees of [0, 90, 180, 270] as const) {
      const rotated = { ...placement, rotationDegrees };
      const point = { xMm: 31.5, yMm: 77.25 };
      const back = unplacePoint(
        placePoint(point, rotated, axes),
        rotated,
        axes,
      );
      expect(back.xMm).toBeCloseTo(point.xMm, 9);
      expect(back.yMm).toBeCloseTo(point.yMm, 9);
    }
  });

  it('returns null when the sheet does not reach the workspace', () => {
    expect(
      plotterSheetMarginsMm({ ...placement, originXmm: 500 }, workspace, axes),
    ).toBeNull();
  });
});

describe('effective layout margins', () => {
  const plotter = { top: 22, right: 5, bottom: 5, left: 15 };

  it('takes the larger margin on each side instead of adding them', () => {
    expect(
      effectiveMarginsMm({ top: 30, right: 15, bottom: 20, left: 10 }, plotter),
    ).toEqual({ top: 30, right: 15, bottom: 20, left: 15 });
  });

  it('lifts a document margin that is narrower than the clamp strip', () => {
    expect(
      effectiveMarginsMm({ top: 20, right: 20, bottom: 20, left: 30 }, plotter)
        .top,
    ).toBe(22);
  });

  it('keeps document margins when no plotter profile applies', () => {
    const document = { top: 20, right: 15, bottom: 20, left: 30 };
    expect(effectiveMarginsMm(document, undefined)).toBe(document);
  });
});

describe('sheet margins shown to the operator', () => {
  it('shows the overlapped margins and where the sheet sits', () => {
    expect(
      describeSheetMargins(
        { top: 20, right: 10, bottom: 20, left: 30 },
        placement,
        workspace,
        axes,
      ),
    ).toEqual([
      'Поля листа, мм: ↑ 22 · ← 30 · → 10 · ↓ 20',
      '  Word: ↑ 20 · ← 30 · станок: ↑ 22 · ← 15',
      '  Лист на станке: X -15 / Y 22 (ноль станка ↔ угол листа)',
    ]);
  });

  it('reads Word margins from a compilation snapshot', () => {
    expect(
      documentMarginsFromSnapshot({
        paperSizes: [
          { marginsMm: { top: 20, right: 10, bottom: 20, left: 30 } },
        ],
      }),
    ).toEqual({ top: 20, right: 10, bottom: 20, left: 30 });
    expect(documentMarginsFromSnapshot({ paperSizes: [] })).toBeNull();
    expect(documentMarginsFromSnapshot(null)).toBeNull();
  });
});

describe('media placement lookup', () => {
  const a5: MediaPlacement = {
    ...placement,
    mediaTypeCode: 'A5',
    paperWidthMm: 135,
    paperHeightMm: 190,
    printableMarginMm: 0,
  };
  const notebook: MediaPlacement = { ...a5, mediaTypeCode: 'NOTEBOOK_48' };

  it('one A5 placement serves every A5 medium', () => {
    const placements = [placement, a5];
    expect(findMediaPlacement(placements, 'A5_SHEETS', 'A5')).toBe(a5);
    expect(findMediaPlacement(placements, 'NOTEBOOK_48', 'A5')).toBe(a5);
    expect(findMediaPlacement(placements, 'CLIENT_MEDIA', 'A5')).toBe(a5);
    expect(findMediaPlacement(placements, 'A4_SHEETS', 'A4')).toBe(placement);
  });

  it('a placement for the exact media code wins over its format', () => {
    expect(findMediaPlacement([a5, notebook], 'NOTEBOOK_48', 'A5')).toBe(
      notebook,
    );
  });

  it('skips unverified placements when asked', () => {
    const draft = { ...a5, isVerified: false };
    expect(
      findMediaPlacement([draft], 'A5_SHEETS', 'A5', true),
    ).toBeUndefined();
    expect(findMediaPlacement([draft], 'A5_SHEETS', 'A5')).toBe(draft);
    expect(findMediaPlacement([placement], 'A5_SHEETS', 'A5')).toBeUndefined();
  });

  it('A5 compilations ignore Word margins on the operator screen', () => {
    expect(
      documentMarginsFromSnapshot({
        pageGeometry: {
          widthMm: 135,
          heightMm: 190,
          ignoreDocumentMargins: true,
        },
        paperSizes: [
          { marginsMm: { top: 20, right: 10, bottom: 20, left: 30 } },
        ],
      }),
    ).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });
});
