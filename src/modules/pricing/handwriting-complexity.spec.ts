import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { createPrototypeHandwritingAsset } from '../compiler/handwriting/prototype-handwriting.asset.js';
import type { HandwritingAsset } from '../compiler/compilation.types.js';
import {
  customHandwritingCoefficient,
  measureInkDensity,
} from './handwriting-complexity.js';

const inter = loadSystemHandwritingAsset('INTER').asset;

/** The same hand with every stroke written `times` over. */
function heavier(asset: HandwritingAsset, times: number): HandwritingAsset {
  return {
    ...asset,
    glyphs: asset.glyphs.map((glyph) => ({
      ...glyph,
      variants: glyph.variants.map((variant) => ({
        ...variant,
        strokes: Array.from({ length: times }, () => variant.strokes).flat(),
      })),
    })),
  };
}

/** The same hand drawn `factor` times wider: same ink per letter. */
function wider(asset: HandwritingAsset, factor: number): HandwritingAsset {
  return {
    ...asset,
    glyphs: asset.glyphs.map((glyph) => ({
      ...glyph,
      advanceWidth: glyph.advanceWidth * factor,
    })),
  };
}

describe('custom handwriting coefficient', () => {
  it('gives the approved base to a hand as dense as the reference', () => {
    expect(customHandwritingCoefficient(inter, inter, '1.2')).toBe('1.20');
  });

  it('charges more for a hand that draws more per line, up to the cap', () => {
    expect(customHandwritingCoefficient(heavier(inter, 2), inter, '1.2')).toBe(
      '1.50',
    );
  });

  it('rounds up to 0.05', () => {
    expect(customHandwritingCoefficient(wider(inter, 0.9), inter, '1.2')).toBe(
      '1.35',
    );
  });

  it('never goes below the approved base for a light hand', () => {
    expect(customHandwritingCoefficient(wider(inter, 3), inter, '1.2')).toBe(
      '1.20',
    );
  });

  it('returns null when too few letters can be measured', () => {
    const tiny: HandwritingAsset = {
      ...inter,
      glyphs: inter.glyphs.slice(0, 3),
    };
    expect(customHandwritingCoefficient(tiny, inter, '1.2')).toBeNull();
  });

  it('measures real fonts within the expected range', () => {
    const montserrat = loadSystemHandwritingAsset('MONTSERRAT').asset;
    const prototype = createPrototypeHandwritingAsset();
    expect(measureInkDensity(inter).perEm).toBeGreaterThan(0);
    for (const asset of [montserrat, prototype]) {
      const value = customHandwritingCoefficient(asset, inter, '1.2');
      expect(value).not.toBeNull();
      expect(Number(value)).toBeGreaterThanOrEqual(1.2);
      expect(Number(value)).toBeLessThanOrEqual(1.5);
    }
  });
});
