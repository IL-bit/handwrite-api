import type {
  HandwritingAsset,
  HandwritingGlyph,
} from '../compilation.types.js';

/** Capitals that stand on the baseline in both alphabets. */
const CYRILLIC_CAPITALS = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
const LATIN_CAPITALS = 'ABCDEFGHIKLMNOPRSTUVWXYZ';
/** Too few letters to tell the height of an alphabet. */
const MIN_CAPITALS = 5;
/** A difference smaller than this is the hand, not the template cell. */
const HEIGHT_TOLERANCE = 0.05;
/** Never change the letters by more than this. */
const MAX_SCALE = 1.3;
const MIN_SCALE = 0.7;

const cache = new WeakMap<HandwritingAsset, HandwritingAsset>();

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** Heights and bottoms of the letters of `alphabet` the asset has. */
function capitals(
  glyphs: Map<string, HandwritingGlyph>,
  alphabet: string,
): { heights: number[]; bottoms: number[] } {
  const heights: number[] = [];
  const bottoms: number[] = [];
  for (const letter of alphabet) {
    const box = glyphs.get(letter)?.boundingBox;
    if (box === undefined || box.maxY <= box.minY) continue;
    heights.push(box.maxY - box.minY);
    bottoms.push(box.maxY);
  }
  return { heights, bottoms };
}

function scaleGlyph(
  glyph: HandwritingGlyph,
  scale: number,
  baseline: number,
): HandwritingGlyph {
  const left = glyph.boundingBox.minX;
  const x = (value: number) => left + (value - left) * scale;
  const y = (value: number) => baseline + (value - baseline) * scale;
  return {
    ...glyph,
    advanceWidth: glyph.advanceWidth * scale,
    boundingBox: {
      minX: x(glyph.boundingBox.minX),
      minY: y(glyph.boundingBox.minY),
      maxX: x(glyph.boundingBox.maxX),
      maxY: y(glyph.boundingBox.maxY),
    },
    // Latin letters have no joined («пропись») form, so no anchors to move
    variants: glyph.variants.map((variant) => ({
      ...variant,
      strokes: variant.strokes.map((stroke) => ({
        ...stroke,
        points: stroke.points.map((point) => ({
          x: x(point.x),
          y: y(point.y),
        })),
      })),
    })),
  };
}

/**
 * The asset with its Latin capitals as tall as its Cyrillic ones.
 *
 * Every template cell keeps the size the client wrote in it, and the
 * Latin cells are larger than the «пропись» ones, so a client writes
 * «S» or «L» a fifth taller than «В»: in a line of text they stood out
 * and reached into the line above. A person writes the capitals of both
 * alphabets one height, so the Latin ones are scaled about their own
 * left edge and the baseline (advance included) to the median height of
 * the Cyrillic ones. An asset without enough of both is returned as it is.
 */
export function evenScripts(asset: HandwritingAsset): HandwritingAsset {
  const cached = cache.get(asset);
  if (cached !== undefined) return cached;
  const glyphs = new Map(
    asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
  );
  const cyrillic = capitals(glyphs, CYRILLIC_CAPITALS);
  const latin = capitals(glyphs, LATIN_CAPITALS);
  let result = asset;
  if (
    cyrillic.heights.length >= MIN_CAPITALS &&
    latin.heights.length >= MIN_CAPITALS
  ) {
    const scale = Math.min(
      MAX_SCALE,
      Math.max(MIN_SCALE, median(cyrillic.heights) / median(latin.heights)),
    );
    if (Math.abs(scale - 1) > HEIGHT_TOLERANCE) {
      const baseline = median(latin.bottoms);
      const latinCapital = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
      result = {
        ...asset,
        glyphs: asset.glyphs.map((glyph) =>
          latinCapital.has(glyph.unicodeSequence)
            ? scaleGlyph(glyph, scale, baseline)
            : glyph,
        ),
      };
    }
  }
  cache.set(asset, result);
  return result;
}
