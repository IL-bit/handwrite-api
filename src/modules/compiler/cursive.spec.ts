import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import type {
  CompilationInput,
  CursiveForm,
  HandwritingAsset,
  HandwritingGlyphVariant,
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
  cursiveFormVariant,
  JOIN_GAP_EM,
  JOIN_SLOPE_RATIO,
  TAIL_MAX_EM,
  writtenForm,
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
 * Joined forms as they come from a filled template: a long lead-in from the
 * left mark (x = 0) to the letter body (a closed loop over x 320…480) and a
 * long tail from the body to the right mark (x = 600).
 */
function templateForm(
  id: string,
  form: CursiveForm | undefined,
): HandwritingGlyphVariant {
  const withEntry = form !== 'initial';
  const withExit = form !== 'final';
  return {
    id,
    strokes: [
      {
        closed: true,
        points: [
          { x: 320, y: 500 },
          { x: 320, y: BASELINE_Y },
          { x: 480, y: BASELINE_Y },
          { x: 480, y: 500 },
        ],
      },
      ...(withEntry
        ? [
            {
              closed: false,
              points: [
                { x: 320, y: 560 },
                { x: 200, y: 640 },
                { x: 0, y: BASELINE_Y },
              ],
            },
          ]
        : []),
      ...(withExit
        ? [
            {
              closed: false,
              points: [
                { x: 480, y: 700 },
                { x: 600, y: 680 },
              ],
            },
          ]
        : []),
    ],
    cursive: {
      ...(withEntry ? { entry: { x: 0, y: BASELINE_Y } } : {}),
      ...(withExit ? { exit: { x: 600, y: 680 } } : {}),
      ...(form === undefined ? {} : { form }),
    },
  };
}

/** Template asset; `threeForms` gives lowercase letters HW-SFF-6.0 forms. */
function templateCursiveAsset(threeForms = false): HandwritingAsset {
  const asset = createPrototypeHandwritingAsset();
  return {
    ...asset,
    glyphs: asset.glyphs.map((glyph) => {
      if (!CURSIVE_LETTERS.has(glyph.unicodeSequence)) return glyph;
      const lowercase =
        glyph.unicodeSequence === glyph.unicodeSequence.toLowerCase();
      const forms =
        threeForms && lowercase
          ? [
              templateForm('cursive', 'medial'),
              templateForm('cursive-initial', 'initial'),
              templateForm('cursive-final', 'final'),
            ]
          : threeForms
            ? [templateForm('cursive', 'initial')]
            : [templateForm('cursive', undefined)];
      return { ...glyph, variants: [...glyph.variants, ...forms] };
    }),
  };
}

type Joined = HandwritingGlyphVariant & {
  cursive: NonNullable<HandwritingGlyphVariant['cursive']>;
};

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
  it('joins the letters of a Cyrillic word: each entry follows the previous exit', () => {
    const asset = cursiveAsset();
    const { glyphs, strokes } = compile('мама', 'CURSIVE', asset);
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
    const form = (character: string) =>
      writtenForm(
        asset.glyphs.find((glyph) => glyph.unicodeSequence === character)!
          .variants[1] as Joined,
        1000,
      );
    for (let index = 1; index < glyphs.length; index += 1) {
      expect(
        anchorX(glyphs[index]!, form(glyphs[index]!.character).entry!.x),
      ).toBeCloseTo(
        anchorX(
          glyphs[index - 1]!,
          form(glyphs[index - 1]!.character).exit!.x,
        ) +
          JOIN_GAP_EM * glyphs[0]!.heightMm,
        9,
      );
    }
    expect(
      strokes.filter((stroke) => stroke.sourceId.endsWith(':connector')),
    ).toHaveLength(3);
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

  it('squeezes long connections of template letters, keeping the body and the height', () => {
    const variant = templateForm('cursive', undefined) as Joined;
    const form = writtenForm(variant, 1000);
    const xs = (index: number) =>
      form.strokes[index]!.points.map((point) => point.x);
    // body untouched
    expect(form.strokes[0]!.points).toEqual(variant.strokes[0]!.points);
    // lead-in: 320 units wide, 154 high → no steeper than 2 : 1, i.e. 77
    expect(Math.max(...xs(1)) - Math.min(...xs(1))).toBeCloseTo(77, 6);
    expect(form.strokes[1]!.points.map((point) => point.y)).toEqual(
      variant.strokes[1]!.points.map((point) => point.y),
    );
    expect(form.entry!.x).toBeCloseTo(320 - 77, 4);
    expect(form.entry!.y).toBe(714);
    // tail: from the body edge (480) to the exit, only 20 high → TAIL_MAX_EM
    expect(form.exit!.x - 480).toBeCloseTo(TAIL_MAX_EM * 1000, 6);
  });

  it('writes a word with short joins: body to body is tail + gap + lead-in', () => {
    const { glyphs } = compile('мама', 'CURSIVE', templateCursiveAsset());
    const scale = glyphs[0]!.heightMm / 1000;
    const bodyGap =
      glyphs[1]!.xMm + 320 * scale - (glyphs[0]!.xMm + 480 * scale);
    expect(bodyGap).toBeCloseTo(
      // tail + gap (+ room for the 34-unit drop) + lead-in
      (TAIL_MAX_EM * 1000 + JOIN_GAP_EM * 1000 + JOIN_SLOPE_RATIO * 34 + 77) *
        scale,
      6,
    );
  });

  it('takes the start, middle and end forms by the place in the word', () => {
    const asset = templateCursiveAsset(true);
    expect(() => parseHandwritingAsset(asset)).not.toThrow();
    const { glyphs } = compile('мама и Мама', 'CURSIVE', asset);
    expect(glyphs.map((glyph) => glyph.variantId)).toEqual([
      'cursive-initial',
      'cursive',
      'cursive',
      'cursive-final',
      // a one-letter word starts like any word
      'cursive-initial',
      // a capital has one form, joined to the right
      'cursive',
      'cursive',
      'cursive',
      'cursive-final',
    ]);
    expect(glyphs.map((glyph) => glyph.joinPrevious ?? false)).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
      true,
      true,
      true,
    ]);
    const glyph = asset.glyphs.find((item) => item.unicodeSequence === 'ь')!;
    // «ь» never starts a word: without a start form the end form is used
    const withoutInitial = {
      ...glyph,
      variants: glyph.variants.filter(
        (variant) => variant.id !== 'cursive-initial',
      ),
    };
    expect(cursiveFormVariant(withoutInitial, false, false)?.id).toBe(
      'cursive-final',
    );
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
    const noExit = cursiveAsset();
    noExit.glyphs.find(
      (item) => item.unicodeSequence === 'м',
    )!.variants[1]!.cursive = { entry: { x: 0, y: 714 } };
    expect(() => parseHandwritingAsset(noExit)).toThrow(
      'INVALID_HANDWRITING_ASSET',
    );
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
