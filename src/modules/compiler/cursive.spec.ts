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
  TAIL_MAX_EM,
  writtenForm,
} from './handwriting/cursive.js';
import { CUT_JOIN_GAP_EM } from './handwriting/natural-variation.js';
import {
  HandwritingEngine,
  parseHandwritingAsset,
  WORD_MIN_GAP_X_HEIGHTS,
} from './handwriting/handwriting-engine.js';
import { printBody } from './handwriting/punctuation.js';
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
  naturalVariation = false,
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
    .vectorize(layout, asset, 'seed', { naturalVariation })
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

  it('joins letters written without a lead-in or a tail at the edges of their ink', () => {
    // «о» as a hand writes it: an oval, no lead-in and no tail
    const base = cursiveAsset();
    const asset: HandwritingAsset = {
      ...base,
      glyphs: base.glyphs.map((glyph) =>
        glyph.unicodeSequence !== 'о'
          ? glyph
          : {
              ...glyph,
              variants: [
                ...glyph.variants.filter((v) => v.cursive === undefined),
                {
                  id: 'cursive',
                  strokes: [
                    {
                      closed: true,
                      points: [
                        { x: 100, y: 500 },
                        { x: 0, y: 600 },
                        { x: 100, y: BASELINE_Y },
                        { x: 200, y: 600 },
                      ],
                    },
                  ],
                  cursive: { form: 'free' },
                },
              ],
            },
      ),
    };
    const { glyphs, strokes } = compile('мом', 'CURSIVE', asset);
    expect(glyphs.map((glyph) => glyph.joinPrevious ?? false)).toEqual([
      false,
      true,
      true,
    ]);
    expect(
      strokes.filter((stroke) => stroke.sourceId.endsWith(':connector')),
    ).toHaveLength(2);
  });

  it('keeps the ink of varied joined letters clear of the letter before', () => {
    // two samples of a letter of different width: the blend of them is
    // wider than the sample the layout placed
    const base = templateCursiveAsset();
    const asset: HandwritingAsset = {
      ...base,
      glyphs: base.glyphs.map((glyph) => {
        const sample = glyph.variants.find((v) => v.cursive !== undefined);
        if (sample === undefined) return glyph;
        const widen = (point: { x: number; y: number }) => ({
          x: 300 + (point.x - 300) * 1.8,
          y: point.y,
        });
        const wide: HandwritingGlyphVariant = {
          id: 'cursive-2',
          strokes: sample.strokes.map((stroke) => ({
            ...stroke,
            points: stroke.points.map(widen),
          })),
          cursive: {
            ...sample.cursive,
            ...(sample.cursive!.entry === undefined
              ? {}
              : { entry: widen(sample.cursive!.entry) }),
            ...(sample.cursive!.exit === undefined
              ? {}
              : { exit: widen(sample.cursive!.exit) }),
          },
        };
        return { ...glyph, variants: [...glyph.variants, wide] };
      }),
    };
    const { glyphs, strokes } = compile(
      'мама мыла раму мама мыла раму',
      'CURSIVE',
      asset,
      true,
    );
    const extent = new Map<string, { min: number; max: number }>();
    for (const stroke of strokes) {
      if (stroke.sourceId.endsWith(':connector')) continue;
      const id = stroke.sourceId.split(':stroke:')[0]!;
      const e = extent.get(id) ?? { min: Infinity, max: -Infinity };
      for (const point of stroke.points) {
        e.min = Math.min(e.min, point.xMm);
        e.max = Math.max(e.max, point.xMm);
      }
      extent.set(id, e);
    }
    for (let index = 1; index < glyphs.length; index += 1) {
      if (glyphs[index]!.joinPrevious !== true) continue;
      expect(extent.get(glyphs[index]!.id)!.min).toBeGreaterThan(
        extent.get(glyphs[index - 1]!.id)!.max,
      );
    }
  });

  it('keeps a space between words when varied letters grow', () => {
    const base = templateCursiveAsset();
    // every sample a much wider one: words grow into the spaces
    const asset: HandwritingAsset = {
      ...base,
      glyphs: base.glyphs.map((glyph) => ({
        ...glyph,
        variants: glyph.variants.map((variant) => {
          const widen = (point: { x: number; y: number }) => ({
            x: 300 + (point.x - 300) * 1.8,
            y: point.y,
          });
          return {
            ...variant,
            strokes: variant.strokes.map((stroke) => ({
              ...stroke,
              points: stroke.points.map(widen),
            })),
            ...(variant.cursive === undefined
              ? {}
              : {
                  cursive: {
                    ...variant.cursive,
                    ...(variant.cursive.entry === undefined
                      ? {}
                      : { entry: widen(variant.cursive.entry) }),
                    ...(variant.cursive.exit === undefined
                      ? {}
                      : { exit: widen(variant.cursive.exit) }),
                  },
                }),
          };
        }),
      })),
    };
    const { glyphs, strokes } = compile(
      'мама мыла раму мама мыла раму',
      'CURSIVE',
      asset,
      true,
    );
    const extent = new Map<string, { min: number; max: number }>();
    for (const stroke of strokes) {
      if (stroke.sourceId.endsWith(':connector')) continue;
      const id = stroke.sourceId.split(':stroke:')[0]!;
      const e = extent.get(id) ?? { min: Infinity, max: -Infinity };
      for (const point of stroke.points) {
        e.min = Math.min(e.min, point.xMm);
        e.max = Math.max(e.max, point.xMm);
      }
      extent.set(id, e);
    }
    const body = printBody(asset);
    const xHeightEm =
      body === undefined ? 0.3 : (body.baseline - body.top) / asset.unitsPerEm;
    let checked = 0;
    for (let index = 1; index < glyphs.length; index += 1) {
      const glyph = glyphs[index]!;
      const before = glyphs[index - 1]!;
      if (glyph.word?.index !== 0 || glyph.baselineYMm !== before.baselineYMm)
        continue;
      checked += 1;
      expect(
        extent.get(glyph.id)!.min - extent.get(before.id)!.max,
      ).toBeGreaterThanOrEqual(
        WORD_MIN_GAP_X_HEIGHTS * xHeightEm * glyph.heightMm - 1e-6,
      );
    }
    expect(checked).toBeGreaterThan(0);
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

  it('writes a word with short joins: a high tail flows into the lead-in at its height', () => {
    const { glyphs, strokes } = compile(
      'мама',
      'CURSIVE',
      templateCursiveAsset(),
    );
    const scale = glyphs[0]!.heightMm / 1000;
    // the lead-in (squeezed) climbs from the baseline to the body; the tail
    // of the previous letter ends 34 units higher: the lead-in starts there
    const written = writtenForm(
      templateForm('cursive', undefined) as Joined,
      1000,
    );
    const leadIn = written.strokes.find(
      (stroke) => stroke.points.at(-1)!.y === BASELINE_Y,
    )!.points;
    const [upper, lower] = [leadIn.at(-2)!, leadIn.at(-1)!];
    const t = (lower.y - 680) / (lower.y - upper.y);
    const cutX = lower.x + (upper.x - lower.x) * t;
    const bodyGap =
      glyphs[1]!.xMm + 320 * scale - (glyphs[0]!.xMm + 480 * scale);
    expect(bodyGap).toBeCloseTo(
      (TAIL_MAX_EM * 1000 + CUT_JOIN_GAP_EM * 1000 + (320 - cutX)) * scale,
      6,
    );
    // the join runs level from the tail to the cut lead-in
    const connector = strokes.find((stroke) =>
      stroke.sourceId.startsWith(`${glyphs[1]!.id}:connector`),
    )!;
    expect(connector.points[0]!.yMm).toBeCloseTo(
      connector.points.at(-1)!.yMm,
      6,
    );
    expect(connector.points[0]!.xMm).toBeLessThan(connector.points.at(-1)!.xMm);
  });

  it('writes «пропись» with the drift of a hand, the same way every time', () => {
    const asset = templateCursiveAsset();
    const first = compile('мама мама', 'CURSIVE', asset, true);
    const again = compile('мама мама', 'CURSIVE', asset, true);
    expect(again.strokes).toEqual(first.strokes);
    // the two «а» of a word are not copies of each other
    const shape = (glyph: LayoutGlyph) =>
      first.strokes
        .filter((stroke) => stroke.sourceId === `${glyph.id}:stroke:1`)
        .flatMap((stroke) =>
          stroke.points.map((point) => [point.xMm - glyph.xMm, point.yMm]),
        );
    const shapeA = shape(first.glyphs[1]!);
    const shapeB = shape(first.glyphs[3]!);
    // some point of one is away from every point of the other
    expect(
      Math.max(
        ...shapeA.map((point) =>
          Math.min(
            ...shapeB.map((other) =>
              Math.hypot(point[0]! - other[0]!, point[1]! - other[1]!),
            ),
          ),
        ),
      ),
    ).toBeGreaterThan(0.005);
    // print text of a traced hand varies too, the same way every time
    const print = compile('мама', undefined, asset, true);
    expect(print.strokes).toEqual(
      compile('мама', undefined, asset, true).strokes,
    );
    expect(print.strokes).not.toEqual(
      compile('мама', undefined, asset).strokes,
    );
  });

  it('reads «<», «>» and «&» written in Word as themselves', () => {
    const normalized = new DocumentNormalizer().normalize(
      docx('x &lt; 2 &amp;&amp; y &gt; 1 &#8212; &#x41;'),
      'a'.repeat(64),
    );
    const text = normalized.sections
      .flatMap((section) => section.blocks)
      .flatMap((block) => ('runs' in block ? block.runs : []))
      .map((run) => run.text)
      .join('');
    expect(text).toBe('x < 2 && y > 1 — A');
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

  it('comes level onto the top of a loop it joins', () => {
    const to = { xMm: 14, yMm: 18 };
    const points = connectorPoints({ xMm: 10, yMm: 22 }, to, 8, {
      arriveLevel: true,
    });
    const before = points.at(-2)!;
    // the last step runs forward, nearly flat, never down into the loop
    expect(before.xMm).toBeLessThan(to.xMm);
    expect(Math.abs(before.yMm - to.yMm)).toBeLessThan(
      (to.xMm - before.xMm) * 0.5,
    );
  });
});
