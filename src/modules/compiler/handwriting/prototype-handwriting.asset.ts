import type {
  HandwritingAsset,
  HandwritingGlyph,
} from '../compilation.types.js';

/**
 * Characters of every handwriting template before HW-SFF-5.0 (and of the
 * legacy HW-FONT-2.0 upload template).
 */
export const BASE_HANDWRITING_CHARACTERS =
  'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ' +
  'абвгдеёжзийклмнопрстуфхцчшщъыьэюя' +
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' +
  'ҢңӨөҮү' +
  '0123456789' +
  '.,!?:;-—()[]«»"\'№' +
  '+−=×÷%√<>≤≥' +
  '@#&/\\*_';

/** Added in HW-SFF-5.0: with them every printable ASCII character is covered. */
export const CODE_HANDWRITING_CHARACTERS = '{}|~^$`';

/**
 * Mirrors `CHARACTER_GROUPS` of `handwriting-engine/template_spec.py` and
 * `SUPPORTED_CHARACTERS` of `scripts/generate-system-font-asset.py`, in the
 * same order (system font assets list their glyphs in this order).
 */
export const SUPPORTED_HANDWRITING_CHARACTERS =
  BASE_HANDWRITING_CHARACTERS + CODE_HANDWRITING_CHARACTERS;

/**
 * Added in HW-SFF-7.0 (`MATH_GROUPS` of `template_spec.py`): Greek letters
 * and signs of school and university math. System fonts do not have them.
 */
export const MATH_HANDWRITING_CHARACTERS =
  'αβγδεθλμπρστφωΔΣΩΦ' + '±≈≠≡∞∫∑∂∇→⇒⇔∈∉⊂∪∩∅∀∃°∠⊥∥·′';

/** Template versions whose grid has the code symbols. */
const TEMPLATES_WITH_CODE_CHARACTERS: ReadonlySet<string> = new Set([
  'HW-SFF-6.0',
  'HW-SFF-5.0',
]);

/** HW-SFF-7.0 / 7.1 blanks: «печатный» and «пропись» (`-C`). */
const TEMPLATES_WITH_MATH_CHARACTERS: ReadonlySet<string> = new Set([
  'HW-SFF-7.1',
  'HW-SFF-7.1-C',
  'HW-SFF-7.0',
  'HW-SFF-7.0-C',
]);

/**
 * Glyphs a handwriting made from a template version must have: a client who
 * filled an older template is not asked for cells it never had. In a
 * «пропись» blank the Russian/Kyrgyz letters come from its joined writing.
 */
export function requiredHandwritingCharacters(
  templateVersion: string | null | undefined,
): string {
  if (templateVersion === null || templateVersion === undefined)
    return BASE_HANDWRITING_CHARACTERS;
  if (TEMPLATES_WITH_MATH_CHARACTERS.has(templateVersion))
    return SUPPORTED_HANDWRITING_CHARACTERS + MATH_HANDWRITING_CHARACTERS;
  return TEMPLATES_WITH_CODE_CHARACTERS.has(templateVersion)
    ? SUPPORTED_HANDWRITING_CHARACTERS
    : BASE_HANDWRITING_CHARACTERS;
}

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
