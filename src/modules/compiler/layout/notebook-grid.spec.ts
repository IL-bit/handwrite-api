import type {
  HandwritingAsset,
  HandwritingGlyphVariant,
} from '../compilation.types.js';
import {
  measureHand,
  WORD_BASELINE_SHARE,
  WORD_X_HEIGHT_SHARE,
  wordLineMetrics,
} from './notebook-grid.js';

const stem = (top: number, bottom: number): HandwritingGlyphVariant => ({
  id: 'default',
  strokes: [
    {
      closed: false,
      points: [
        { x: 100, y: top },
        { x: 100, y: bottom },
      ],
    },
  ],
});

/** A traced template hand: lowercase 0.15 em, capitals and tails long. */
const hand = {
  unitsPerEm: 1000,
  glyphs: [
    ...[...'аеон'].map((letter) => ({
      unicodeSequence: letter,
      variants: [stem(550, 700)],
    })),
    { unicodeSequence: 'Т', variants: [stem(340, 700)] },
    { unicodeSequence: 'р', variants: [stem(550, 930)] },
  ],
} as unknown as HandwritingAsset;

describe('sizing a hand on a Word line', () => {
  it('measures the hand by its ink, not by its em box', () => {
    expect(measureHand(hand, false, [...'Тор'])).toEqual({
      units: 1000,
      baseline: 700,
      xHeight: 150,
      ascent: 360,
      descent: 230,
    });
  });

  it('writes lowercase letters in Word proportion to the line', () => {
    const fit = wordLineMetrics(measureHand(hand, false, [...'он']), 10);
    expect(fit.xHeightMm).toBeCloseTo(WORD_X_HEIGHT_SHARE * 10, 6);
    // the em box of such a hand is far larger than the line: its ink is not
    expect(fit.emMm).toBeCloseTo(26, 6);
    expect(fit.emBottomOffsetMm - (300 / 1000) * fit.emMm).toBeCloseTo(
      WORD_BASELINE_SHARE * 10,
      6,
    );
  });

  it('shrinks the hand so a capital never rises above the line top', () => {
    const fit = wordLineMetrics(measureHand(hand, false, [...'Тон']), 10);
    const ascentMm = (360 / 1000) * fit.emMm;
    expect(ascentMm).toBeCloseTo(WORD_BASELINE_SHARE * 10, 6);
    expect(fit.xHeightMm).toBeLessThan(WORD_X_HEIGHT_SHARE * 10);
  });
});
