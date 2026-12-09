import type {
  HandwritingAsset,
  HandwritingGlyph,
} from '../compilation.types.js';
import { evenScripts } from './script-height.js';

/** A capital `height` units tall standing on the baseline (y 700). */
function capital(letter: string, height: number): HandwritingGlyph {
  return {
    unicodeSequence: letter,
    advanceWidth: 300,
    boundingBox: { minX: 100, minY: 700 - height, maxX: 300, maxY: 700 },
    variants: [
      {
        id: 'default',
        strokes: [
          {
            closed: false,
            points: [
              { x: 100, y: 700 },
              { x: 300, y: 700 - height },
            ],
          },
        ],
      },
    ],
  };
}

function asset(cyrillic: number, latin: number): HandwritingAsset {
  return {
    schemaVersion: 1,
    unitsPerEm: 1000,
    ascent: 850,
    descent: 150,
    defaultAdvance: 500,
    glyphs: [
      ...[...'АБВГДЕ'].map((letter) => capital(letter, cyrillic)),
      ...[...'ABCDEF'].map((letter) => capital(letter, latin)),
      capital('a', 150),
    ],
  };
}

const glyph = (value: HandwritingAsset, letter: string) =>
  value.glyphs.find((candidate) => candidate.unicodeSequence === letter)!;

describe('evenScripts', () => {
  it('writes Latin capitals as tall as the Cyrillic ones, on the same baseline', () => {
    const even = evenScripts(asset(320, 400));
    const b = glyph(even, 'B');

    expect(b.boundingBox.maxY).toBeCloseTo(700);
    expect(b.boundingBox.maxY - b.boundingBox.minY).toBeCloseTo(320);
    // narrower too, from the same left edge, and so is its advance
    expect(b.boundingBox.minX).toBeCloseTo(100);
    expect(b.boundingBox.maxX).toBeCloseTo(260);
    expect(b.advanceWidth).toBeCloseTo(240);
    expect(b.variants[0]!.strokes[0]!.points[1]).toEqual({
      x: expect.closeTo(260),
      y: expect.closeTo(380),
    });
    // Cyrillic and lower-case letters are left alone
    expect(glyph(even, 'Б').boundingBox.minY).toBe(380);
    expect(glyph(even, 'a').boundingBox.minY).toBe(550);
  });

  it('leaves a hand whose alphabets are already one height', () => {
    const value = asset(320, 330);
    expect(evenScripts(value)).toBe(value);
  });

  it('gives the same object for the same asset', () => {
    const value = asset(320, 400);
    expect(evenScripts(value)).toBe(evenScripts(value));
  });
});
