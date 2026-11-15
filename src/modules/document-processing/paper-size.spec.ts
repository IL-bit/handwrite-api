import {
  PAPER_SIZE_DEFAULTED,
  PAPER_SIZE_NORMALIZED,
  blockingAnalysisWarnings,
  formatPaperSize,
  resolvePaperSize,
  scaleMargins,
  twipsToMm,
} from './paper-size.js';

describe('paper size policy', () => {
  it('accepts A4 and A3 in both orientations within the tolerance', () => {
    expect(resolvePaperSize(210, 297)).toEqual(
      expect.objectContaining({ kind: 'SUPPORTED', name: 'A4' }),
    );
    expect(resolvePaperSize(299.5, 211)).toEqual({
      kind: 'SUPPORTED',
      name: 'A4',
      size: { width: 297, height: 210 },
    });
    expect(resolvePaperSize(297, 420)).toEqual(
      expect.objectContaining({ kind: 'SUPPORTED', name: 'A3' }),
    );
  });

  it.each([
    ['Letter', 215.9, 279.4],
    ['Legal', 215.9, 355.6],
    ['A5', 148, 210],
    ['B5', 176, 250],
    ['Executive', 184.15, 266.7],
  ])('fits %s into A4', (_name, width, height) => {
    expect(resolvePaperSize(width, height)).toEqual({
      kind: 'NORMALIZED',
      name: 'A4',
      size: { width: 210, height: 297 },
      source: { width, height },
    });
  });

  it('keeps the landscape orientation when normalizing', () => {
    expect(resolvePaperSize(279.4, 215.9)).toEqual(
      expect.objectContaining({
        kind: 'NORMALIZED',
        size: { width: 297, height: 210 },
      }),
    );
  });

  it.each([
    ['larger than A3 (A2)', 420, 594],
    ['smaller than A6', 74, 105],
    ['zero', 0, 0],
    ['broken', Number.NaN, 297],
  ])('rejects a page %s', (_name, width, height) => {
    expect(resolvePaperSize(width, height).kind).toBe('UNSUPPORTED');
  });

  it('reads twips and treats missing or broken values as null', () => {
    expect(twipsToMm('11906')).toBeCloseTo(210, 0);
    expect(twipsToMm(16838)).toBeCloseTo(297, 0);
    expect(twipsToMm(undefined)).toBeNull();
    expect(twipsToMm('')).toBeNull();
    expect(twipsToMm('abc')).toBeNull();
    expect(twipsToMm('-5')).toBeNull();
  });

  it('scales margins proportionally into the target page', () => {
    const margins = scaleMargins(
      { top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 },
      { width: 215.9, height: 279.4 },
      { width: 210, height: 297 },
    );
    expect(margins.left).toBeCloseTo(24.7, 1);
    expect(margins.top).toBeCloseTo(27, 1);
  });

  it('does not block on informational paper warnings', () => {
    expect(
      blockingAnalysisWarnings([
        PAPER_SIZE_NORMALIZED,
        PAPER_SIZE_DEFAULTED,
        'TRACKED_CHANGES_PRESENT',
        7,
      ]),
    ).toEqual(['TRACKED_CHANGES_PRESENT']);
    expect(blockingAnalysisWarnings(null)).toEqual([]);
  });

  it('formats a size for messages', () => {
    expect(formatPaperSize({ width: 215.9, height: 279.4 })).toBe('216×279 мм');
  });
});
