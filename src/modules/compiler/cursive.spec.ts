import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import type {
  CompilationInput,
  HandwritingAsset,
  LayoutGlyph,
  Polyline,
  WritingStyle,
} from './compilation.types.js';
import { DEFAULT_COMPILER_CONFIGURATION } from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import {
  assetSupportsCursive,
  connectorPoints,
  connects,
  CURSIVE_LETTERS,
  JOIN_GAP_EM,
  joinedForm,
} from './handwriting/cursive.js';
import {
  HandwritingEngine,
  parseHandwritingAsset,
} from './handwriting/handwriting-engine.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';

const BASELINE_Y = 714;

/**
 * Prototype asset plus a joined-writing form for every Cyrillic letter:
 * entry at the left on the baseline, exit at the right (`exitY` lets a test
 * move the exit off the baseline to force a connector).
 */
function cursiveAsset(exitY = BASELINE_Y): HandwritingAsset {
  const asset = createPrototypeHandwritingAsset();
  return {
    ...asset,
    glyphs: asset.glyphs.map((glyph) =>
      CURSIVE_LETTERS.has(glyph.unicodeSequence)
        ? {
            ...glyph,
            variants: [
              ...glyph.variants,
              {
                id: 'cursive',
                strokes: [
                  {
                    closed: false,
                    points: [
                      { x: 0, y: BASELINE_Y },
                      { x: 200, y: 300 },
                      { x: 400, y: exitY },
                    ],
                  },
                ],
                cursive: {
                  entry: { x: 0, y: BASELINE_Y },
                  exit: { x: 400, y: exitY },
                },
              },
            ],
          }
        : glyph,
    ),
  };
}

/**
 * Joined forms as they come from a filled template: a long lead-in stroke
 * from the left dot (x = 0) up to the letter body (x 300…500), the body
 * ending with its tail at the exit (x = 600).
 */
function templateCursiveAsset(): HandwritingAsset {
  const asset = createPrototypeHandwritingAsset();
  return {
    ...asset,
    glyphs: asset.glyphs.map((glyph) =>
      CURSIVE_LETTERS.has(glyph.unicodeSequence)
        ? {
            ...glyph,
            variants: [
              ...glyph.variants,
              {
                id: 'cursive',
                strokes: [
                  {
                    closed: false,
                    points: [
                      { x: 330, y: 500 },
                      { x: 200, y: 640 },
                      { x: 0, y: BASELINE_Y },
                    ],
                  },
                  {
                    closed: false,
                    points: [
                      { x: 330, y: 500 },
                      { x: 300, y: BASELINE_Y },
                      { x: 500, y: 500 },
                      { x: 600, y: 680 },
                    ],
                  },
                ],
                cursive: {
                  entry: { x: 0, y: BASELINE_Y },
                  exit: { x: 600, y: 680 },
                },
              },
            ],
          }
        : glyph,
    ),
  };
}

function docx(text: string): ValidatedDocx {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701"/>
    </w:sectPr>
  </w:body>
</w:document>`;
  return {
    parts: new Map([['word/document.xml', Buffer.from(xml)]]),
    entryCount: 3,
    uncompressedBytes: xml.length,
  };
}

function input(writingStyle?: WritingStyle): CompilationInput {
  return {
    schemaVersion: 1,
    compilationId: 'compilation-1',
    orderId: 'order-1',
    orderVersion: 1,
    sourceFileId: 'source-1',
    sourceSha256: 'a'.repeat(64),
    documentAnalysisId: 'analysis-1',
    documentAnalysisVersion: 1,
    parserVersion: 'docx-normalizer-v2',
    renderer: { name: 'test', version: '1' },
    pageCount: 1,
    paperSizes: [],
    contentCategories: ['MAIN_TEXT'],
    handwritingProfileId: 'profile-1',
    handwritingAsset: { id: 'asset-1', version: 1, sha256: 'b'.repeat(64) },
    toolsByCategory: { MAIN_TEXT: 'tool-main' },
    density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
    compilerConfiguration: { id: 'config-2', version: 2, checksum: 'c' },
    ...(writingStyle === undefined ? {} : { writingStyle }),
    createdAt: '2026-11-18T00:00:00.000Z',
  };
}

function compile(
  text: string,
  writingStyle?: WritingStyle,
  asset: HandwritingAsset = cursiveAsset(),
): { glyphs: LayoutGlyph[]; strokes: Polyline[] } {
  const normalized = new DocumentNormalizer().normalize(
    docx(text),
    'a'.repeat(64),
  );
  const layout = new PageLayoutEngine().layout(
    normalized,
    asset,
    DEFAULT_COMPILER_CONFIGURATION,
    input(writingStyle),
    false,
  );
  const strokes = new HandwritingEngine()
    .vectorize(layout, asset, 'seed')
    .flatMap((group) => group.strokes);
  return { glyphs: layout.pages.flatMap((page) => page.glyphs), strokes };
}

/** x of the glyph's anchor on the sheet (font units → mm). */
function anchorX(glyph: LayoutGlyph, fontX: number): number {
  return glyph.xMm + (fontX * glyph.heightMm) / 1000;
}

describe('cursive («пропись») compilation', () => {
  it('joins the letters of a Cyrillic word: each entry lands on the previous exit', () => {
    const { glyphs, strokes } = compile('мама', 'CURSIVE');
    expect(glyphs.map((glyph) => glyph.variantId)).toEqual([
      'cursive',
      'cursive',
      'cursive',
      'cursive',
    ]);
    expect(glyphs.map((glyph) => glyph.joinPrevious ?? false)).toEqual([
      false,
      true,
      true,
      true,
    ]);
    for (let index = 1; index < glyphs.length; index += 1) {
      expect(anchorX(glyphs[index]!, 0)).toBeCloseTo(
        anchorX(glyphs[index - 1]!, 400),
        9,
      );
    }
    // anchors coincide → the letters touch, no extra connector stroke
    expect(
      strokes.some((stroke) => stroke.sourceId.endsWith(':connector')),
    ).toBe(false);
  });

  it('draws a smooth connector when the exit is off the entry height', () => {
    const { strokes } = compile('мама', 'CURSIVE', cursiveAsset(600));
    const connectors = strokes.filter((stroke) =>
      stroke.sourceId.endsWith(':connector'),
    );
    expect(connectors).toHaveLength(3);
    for (const connector of connectors) {
      expect(connector.points.length).toBeGreaterThan(2);
    }
  });

  it('shortens the lead-in of a joined letter: one short join, not lead-in plus tail', () => {
    const asset = templateCursiveAsset();
    const { glyphs, strokes } = compile('мама', 'CURSIVE', asset);
    const scale = glyphs[0]!.heightMm / 1000;
    // first letter keeps its whole lead-in, the others start near the body
    const leadIns = strokes.filter((stroke) =>
      stroke.sourceId.endsWith(':stroke:1'),
    );
    expect(leadIns).toHaveLength(4);
    const leadInWidth = (index: number) => {
      const xs = leadIns[index]!.points.map((point) => point.xMm);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(leadInWidth(0)).toBeCloseTo(330 * scale, 6);
    for (let index = 1; index < 4; index += 1)
      expect(leadInWidth(index)).toBeCloseTo(60 * scale, 6);
    // connector spans the join gap from the previous exit
    const connectors = strokes.filter((stroke) =>
      stroke.sourceId.endsWith(':connector'),
    );
    expect(connectors).toHaveLength(3);
    for (const [index, connector] of connectors.entries()) {
      expect(connector.points[0]!.xMm).toBeCloseTo(
        anchorX(glyphs[index]!, 600),
        9,
      );
      expect(connector.points.at(-1)!.xMm).toBeCloseTo(
        anchorX(glyphs[index]!, 600) + JOIN_GAP_EM * glyphs[0]!.heightMm,
        9,
      );
    }
    // each next letter starts ~ the tail + gap after the previous body,
    // not a whole lead-in (330 units) further
    const step = glyphs[1]!.xMm - glyphs[0]!.xMm;
    expect(step).toBeCloseTo((600 + JOIN_GAP_EM * 1000 - 270) * scale, 9);
  });

  it('leaves a joined form without a separate lead-in as it is', () => {
    const variant = cursiveAsset().glyphs.find(
      (glyph) => glyph.unicodeSequence === 'м',
    )!.variants[1]!;
    const form = joinedForm(
      variant as typeof variant & {
        cursive: NonNullable<typeof variant.cursive>;
      },
      1000,
    );
    expect(form.trimmed).toBe(false);
    expect(form.strokes).toBe(variant.strokes);
  });

  it('keeps print text free of joined-writing forms', () => {
    const { glyphs, strokes } = compile('мама', undefined);
    expect(glyphs.every((glyph) => glyph.variantId === undefined)).toBe(true);
    // print variant of the prototype has two strokes per letter
    expect(strokes).toHaveLength(8);
  });

  it('breaks the join at spaces, Latin letters and digits', () => {
    const { glyphs } = compile('ма ma м1а', 'CURSIVE');
    expect(
      glyphs.map((glyph) => [glyph.character, glyph.joinPrevious ?? false]),
    ).toEqual([
      ['м', false],
      ['а', true],
      ['m', false],
      ['a', false],
      ['м', false],
      ['1', false],
      ['а', false],
    ]);
    expect(
      glyphs
        .filter((glyph) => /[a-z1]/u.test(glyph.character))
        .every((glyph) => glyph.variantId === undefined),
    ).toBe(true);
  });

  it('does not join after Г, П, Т or into a capital', () => {
    expect(connects('Г', 'а')).toBe(false);
    expect(connects('П', 'а')).toBe(false);
    expect(connects('М', 'а')).toBe(true);
    expect(connects('а', 'М')).toBe(false);
    expect(connects('ө', 'ң')).toBe(true);
    expect(connects('a', 'b')).toBe(false);
  });

  it('wraps long cursive lines inside the text column', () => {
    const { glyphs, strokes } = compile(
      Array.from({ length: 40 }, () => 'мама').join(' '),
      'CURSIVE',
    );
    expect(
      new Set(glyphs.map((glyph) => glyph.baselineYMm)).size,
    ).toBeGreaterThan(1);
    for (const stroke of strokes) {
      for (const point of stroke.points) {
        expect(point.xMm).toBeLessThanOrEqual(210 - 10 + 1e-6);
        expect(point.xMm).toBeGreaterThanOrEqual(30 - 1e-6);
      }
    }
  });
});

describe('cursive asset', () => {
  it('supports «пропись» only when every RU/KY letter has a joined form', () => {
    expect(assetSupportsCursive(cursiveAsset())).toBe(true);
    expect(assetSupportsCursive(createPrototypeHandwritingAsset())).toBe(false);
    const partial = cursiveAsset();
    partial.glyphs = partial.glyphs.map((glyph) =>
      glyph.unicodeSequence === 'ң'
        ? { ...glyph, variants: glyph.variants.slice(0, 1) }
        : glyph,
    );
    expect(assetSupportsCursive(partial)).toBe(false);
  });

  it('validates anchors and accepts assets without them', () => {
    expect(() => parseHandwritingAsset(cursiveAsset())).not.toThrow();
    const broken = cursiveAsset();
    const glyph = broken.glyphs.find((item) => item.unicodeSequence === 'м')!;
    glyph.variants[1]!.cursive = {
      entry: { x: 400, y: 0 },
      exit: { x: 100, y: 0 },
    };
    expect(() => parseHandwritingAsset(broken)).toThrow(
      'INVALID_HANDWRITING_ASSET',
    );
  });

  it('builds connectors from exit to entry', () => {
    const points = connectorPoints({ xMm: 10, yMm: 20 }, { xMm: 12, yMm: 21 });
    expect(points[0]).toEqual({ xMm: 10, yMm: 20 });
    expect(points.at(-1)).toEqual({ xMm: 12, yMm: 21 });
  });
});
