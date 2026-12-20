import type { HandwritingAsset } from '../compiler/compilation.types.js';

/**
 * Letters of an ordinary Russian/Kyrgyz lecture, roughly in their natural
 * frequency, so common letters weigh more than rare ones. Characters a font
 * lacks are skipped for both fonts being compared.
 */
const REFERENCE_TEXT =
  'Конспект лекции по истории: основные понятия, причины и последствия. ' +
  'Студент записывает определения, даты и примеры, чтобы подготовиться к экзамену. ' +
  'Кыргыз тили боюнча сабак: өлкөнүн тарыхы, үй-бүлө жана маданият. ' +
  'Глава 1. Введение в анатомию человека и общие сведения о клетке.';

/**
 * A pen lift costs the plotter about as much time as drawing this many em of
 * line (0.2 s lift at 20 mm/s draw speed on a 7 mm em, see the compiler
 * simulation settings). Only the lift term depends on scale.
 */
const PEN_LIFT_EM = (0.2 * 20) / 7;

/**
 * Cap of the automatic coefficient of a client's own handwriting. The floor
 * is the owner-approved custom default: a light hand never costs less.
 */
export const CUSTOM_COEFFICIENT_MAX = 1.5;
const COEFFICIENT_STEP = 0.05;

export interface InkDensity {
  /** Pen-down length plus pen lifts, per em of line written. */
  perEm: number;
  /** Reference characters this font has. */
  characters: number;
}

function strokeLength(points: Array<{ x: number; y: number }>): number {
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    length += Math.hypot(current.x - previous.x, current.y - previous.y);
  }
  return length;
}

/**
 * Plot effort of one glyph in em: its variants averaged, each variant as
 * pen-down length plus one lift per stroke.
 */
function glyphEffort(
  glyph: HandwritingAsset['glyphs'][number],
  unitsPerEm: number,
): number | null {
  const variants = glyph.variants.filter(
    (variant) => variant.cursive === undefined,
  );
  const used = variants.length > 0 ? variants : glyph.variants;
  if (used.length === 0) return null;
  let total = 0;
  for (const variant of used) {
    let ink = 0;
    for (const stroke of variant.strokes) {
      ink += strokeLength(stroke.points);
    }
    total += ink / unitsPerEm + variant.strokes.length * PEN_LIFT_EM;
  }
  return total / used.length;
}

/**
 * How much the plotter draws per em of written line. Lines are what fills a
 * page, and pages are already billed, so a wide hand costs nothing extra
 * here: only a hand that packs more ink and lifts into the same line does.
 */
export function measureInkDensity(
  asset: HandwritingAsset,
  only?: ReadonlySet<string>,
): InkDensity {
  const glyphs = new Map(
    asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
  );
  let effort = 0;
  let width = 0;
  let characters = 0;
  for (const character of REFERENCE_TEXT) {
    if (character === ' ') continue;
    if (only !== undefined && !only.has(character)) continue;
    const glyph = glyphs.get(character);
    if (glyph === undefined || glyph.advanceWidth <= 0) continue;
    const glyphEffortEm = glyphEffort(glyph, asset.unitsPerEm);
    if (glyphEffortEm === null) continue;
    effort += glyphEffortEm;
    width += glyph.advanceWidth / asset.unitsPerEm;
    characters += 1;
  }
  return { perEm: width > 0 ? effort / width : 0, characters };
}

/**
 * Coefficient for a client's own handwriting: the approved base for custom
 * fonts scaled by how much more (or less) the plotter draws per line than in
 * the reference system font, rounded up to 0.05 and kept between the base
 * and CUSTOM_COEFFICIENT_MAX. Returns null when the hand can't be measured.
 */
export function customHandwritingCoefficient(
  asset: HandwritingAsset,
  reference: HandwritingAsset,
  baseCoefficient: string,
): string | null {
  const shared = new Set(
    asset.glyphs
      .map(({ unicodeSequence }) => unicodeSequence)
      .filter((sequence) =>
        reference.glyphs.some(
          ({ unicodeSequence }) => unicodeSequence === sequence,
        ),
      ),
  );
  const own = measureInkDensity(asset, shared);
  const base = measureInkDensity(reference, shared);
  const baseValue = Number(baseCoefficient);
  if (
    own.characters < 20 ||
    base.perEm <= 0 ||
    own.perEm <= 0 ||
    !Number.isFinite(baseValue)
  ) {
    return null;
  }
  const raw = baseValue * (own.perEm / base.perEm);
  // Integer maths in hundredths avoids 1.2000000002 → 1.25.
  const step = Math.round(COEFFICIENT_STEP * 100);
  const hundredths = Math.ceil(Math.round(raw * 10_000) / 100 / step) * step;
  const floor = Math.round(baseValue * 100);
  const clamped = Math.max(
    Math.min(hundredths, Math.round(CUSTOM_COEFFICIENT_MAX * 100)),
    floor,
  );
  return (clamped / 100).toFixed(2);
}
