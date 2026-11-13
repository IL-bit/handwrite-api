import type {
  HandwritingAsset,
  HandwritingGlyph,
} from '../compilation.types.js';

export const SUPPORTED_HANDWRITING_CHARACTERS =
  'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ' +
  'абвгдеёжзийклмнопрстуфхцчшщъыьэюя' +
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' +
  'ҢңӨөҮү' +
  '0123456789' +
  '.,!?:;-—()[]«»"\'№' +
  '+−=×÷%√<>≤≥' +
  '@#&/\\*_';

function glyphFor(character: string, styleOffset = 0): HandwritingGlyph {
  const code = character.codePointAt(0) ?? 0;
  const middle = 280 + (code % 5) * 90 + styleOffset;
  return {
    unicodeSequence: character,
    advanceWidth: character === '.' || character === ',' ? 420 : 720,
    boundingBox: { minX: 80, minY: 80, maxX: 640, maxY: 920 },
    variants: [
      {
        id: 'default',
        strokes: [
          {
            closed: false,
            points: [
              { x: 100, y: 900 },
              { x: middle, y: 100 },
              { x: 620, y: 900 },
            ],
          },
          {
            closed: false,
            points: [
              { x: 190, y: 610 },
              { x: 535, y: 610 },
            ],
          },
        ],
      },
    ],
  };
}

export function createSystemHandwritingAsset(
  code: 'INTER' | 'MONTSERRAT',
): HandwritingAsset {
  const styleOffset = code === 'INTER' ? -24 : 36;
  const defaultAdvance = code === 'INTER' ? 700 : 760;
  return {
    schemaVersion: 1,
    unitsPerEm: 1000,
    ascent: 900,
    descent: 100,
    defaultAdvance,
    glyphs: [...SUPPORTED_HANDWRITING_CHARACTERS].map((character) => ({
      ...glyphFor(character, styleOffset),
      advanceWidth:
        character === '.' || character === ','
          ? code === 'INTER'
            ? 400
            : 440
          : defaultAdvance,
    })),
  };
}

export function createPrototypeHandwritingAsset(): HandwritingAsset {
  return {
    schemaVersion: 1,
    unitsPerEm: 1000,
    ascent: 900,
    descent: 100,
    defaultAdvance: 720,
    glyphs: [...SUPPORTED_HANDWRITING_CHARACTERS].map(glyphFor),
  };
}
