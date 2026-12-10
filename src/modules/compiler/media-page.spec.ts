import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import { MEDIA_PAGE_GEOMETRY } from '../document-processing/paper-size.js';
import type {
  CompilationInput,
  HandwritingAsset,
  PageLayout,
} from './compilation.types.js';
import { DEFAULT_COMPILER_CONFIGURATION } from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import {
  BASE_HANDWRITING_CHARACTERS,
  createPrototypeHandwritingAsset,
} from './handwriting/prototype-handwriting.asset.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';

const A5 = MEDIA_PAGE_GEOMETRY.A5!;

function docx(documentXml: string): ValidatedDocx {
  return {
    parts: new Map([['word/document.xml', Buffer.from(documentXml)]]),
    entryCount: 3,
    uncompressedBytes: documentXml.length,
  };
}

/** A4 portrait (or landscape) with Word margins 30/15/20/20 mm. */
function document(paragraphs: string, landscape = false): string {
  const size = landscape
    ? '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>'
    : '<w:pgSz w:w="11906" w:h="16838"/>';
  return `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs}
    <w:sectPr>
      ${size}
      <w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701"/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

function input(overrides: Partial<CompilationInput> = {}): CompilationInput {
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
    compilerConfiguration: { id: 'config-1', version: 1, checksum: 'c' },
    createdAt: '2026-11-19T00:00:00.000Z',
    ...overrides,
  };
}

function layout(
  xml: string,
  overrides: Partial<CompilationInput> = {},
  asset: HandwritingAsset = createPrototypeHandwritingAsset(),
): PageLayout {
  const normalized = new DocumentNormalizer().normalize(
    docx(xml),
    'a'.repeat(64),
  );
  return new PageLayoutEngine().layout(
    normalized,
    asset,
    DEFAULT_COMPILER_CONFIGURATION,
    input(overrides),
    false,
  );
}

/** Left edge of the first glyph's ink: notebook letters are set by ink. */
function inkLeft(result: PageLayout): number {
  const glyph = result.pages[0]!.glyphs[0]!;
  const source = createPrototypeHandwritingAsset().glyphs.find(
    (candidate) => candidate.unicodeSequence === glyph.character,
  )!;
  return glyph.xMm + (source.boundingBox.minX / 1000) * glyph.heightMm;
}

const paragraph = (text: string, ind = '') =>
  `<w:p>${ind === '' ? '' : `<w:pPr>${ind}</w:pPr>`}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

describe('A5 media page (sheets and notebooks)', () => {
  it('lays an A4 document out on 135 × 190 mm without Word margins', () => {
    const result = layout(document(paragraph('Абв')), {
      pageGeometry: { ...A5 },
    });

    expect(result.pages[0]?.sizeMm).toEqual({ width: 135, height: 190 });
    expect(result.pages[0]?.printableBounds).toEqual({
      minX: 0,
      minY: 0,
      maxX: 135,
      maxY: 190,
    });
    expect(inkLeft(result)).toBeCloseTo(0, 6);
  });

  it('keeps the plotter strips but not the Word margins', () => {
    const result = layout(document(paragraph('А')), {
      pageGeometry: { ...A5 },
      plotterMarginsMm: { top: 2, right: 0, bottom: 0, left: 3 },
    });

    expect(result.pages[0]?.printableBounds.minX).toBe(3);
    expect(result.pages[0]?.printableBounds.minY).toBe(2);
  });

  it('keeps paragraph and list indents from the left edge of the area', () => {
    // left 10 mm (567 twips), hanging 5 mm (283 twips)
    const result = layout(
      document(paragraph('А', '<w:ind w:left="567" w:hanging="283"/>')),
      { pageGeometry: { ...A5 } },
    );

    expect(inkLeft(result)).toBeCloseTo(10.001 - 4.992, 2);
  });

  it('a negative indent stops at the left edge', () => {
    const result = layout(document(paragraph('А', '<w:ind w:left="-567"/>')), {
      pageGeometry: { ...A5 },
    });

    expect(inkLeft(result)).toBeCloseTo(0, 6);
  });

  it('a landscape document still becomes a portrait A5 page', () => {
    const result = layout(document(paragraph('А'), true), {
      pageGeometry: { ...A5 },
    });

    expect(result.pages[0]?.sizeMm).toEqual({ width: 135, height: 190 });
  });

  it('puts no gap between paragraphs Word sets with no space', () => {
    const tight =
      '<w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>';
    const line = (text: string, pPr: string) =>
      `<w:p>${pPr}<w:r><w:t>${text}</w:t></w:r></w:p>`;
    const baselines = (pPr: string) => {
      const glyphs = layout(document(line('А', pPr) + line('Б', pPr)), {
        pageGeometry: { ...A5 },
      }).pages[0]!.glyphs;
      return glyphs[1]!.baselineYMm - glyphs[0]!.baselineYMm;
    };

    expect(baselines(tight)).toBeCloseTo(A5.grid!.lineHeightMm, 6);
    expect(baselines('')).toBeCloseTo(
      A5.grid!.lineHeightMm + A5.grid!.paragraphSpacingMm,
      6,
    );
  });

  it('gives a paragraph with no Word spacing none when the document sets spacing', () => {
    const spaced = '<w:pPr><w:spacing w:before="120"/></w:pPr>';
    const line = (text: string, pPr = '') =>
      `<w:p>${pPr}<w:r><w:t>${text}</w:t></w:r></w:p>`;
    const glyphs = layout(document(line('А', spaced) + line('Б') + line('В')), {
      pageGeometry: { ...A5 },
    }).pages[0]!.glyphs;

    expect(glyphs[2]!.baselineYMm - glyphs[1]!.baselineYMm).toBeCloseTo(
      A5.grid!.lineHeightMm,
      6,
    );
  });

  it('the same text needs more A5 pages than A4 pages', () => {
    const text = Array.from({ length: 900 }, () => 'слово').join(' ');
    const a4 = layout(document(paragraph(text)));
    const a5 = layout(document(paragraph(text)), { pageGeometry: { ...A5 } });

    expect(a5.pages.length).toBeGreaterThan(a4.pages.length);
  });

  it('without page geometry the document page and margins are used', () => {
    const result = layout(document(paragraph('А')));

    expect(result.pages[0]?.sizeMm.width).toBeCloseTo(210, 1);
    expect(result.pages[0]?.sizeMm.height).toBeCloseTo(297, 1);
    expect(result.pages[0]?.printableBounds.minX).toBeCloseTo(30.003, 2);
  });
});

/**
 * Handwriting measured like a filled template: lowercase ink 400..700
 * (x-height 300 units, baseline 700), capitals 200..700, «у» down to 850.
 */
function notebookAsset(): HandwritingAsset {
  const asset = createPrototypeHandwritingAsset();
  asset.glyphs = asset.glyphs.map((glyph) => {
    const character = glyph.unicodeSequence;
    const top = character !== character.toLowerCase() ? 200 : 400;
    const bottom = character === 'у' ? 850 : 700;
    return {
      ...glyph,
      advanceWidth: 500,
      boundingBox: { minX: 100, minY: top, maxX: 400, maxY: bottom },
      variants: [
        {
          id: 'default',
          strokes: [
            {
              closed: false,
              points: [
                { x: 100, y: bottom },
                { x: 250, y: top },
                { x: 400, y: 700 },
              ],
            },
          ],
        },
      ],
    };
  });
  return asset;
}

/** Handwriting baseline of a placed glyph on the sheet, mm. */
function handwritingBaseline(glyph: {
  baselineYMm: number;
  heightMm: number;
}): number {
  return glyph.baselineYMm - glyph.heightMm + (700 / 1000) * glyph.heightMm;
}

describe('notebook grid (A5)', () => {
  const words = (count: number) =>
    Array.from({ length: count }, () => 'слову').join(' ');

  it('a lowercase letter is one 5 mm cell, the baseline is the bottom of the first line', () => {
    const result = layout(
      document(paragraph('мама')),
      {
        pageGeometry: { ...A5 },
      },
      notebookAsset(),
    );
    const glyph = result.pages[0]!.glyphs[0]!;

    // x-height 300 units → 5 mm; capitals (500 units) then reach 8.3 mm
    expect((300 / 1000) * glyph.heightMm).toBeCloseTo(5, 6);
    expect(handwritingBaseline(glyph)).toBeCloseTo(10, 6);
  });

  it('lines follow every 10 mm and a paragraph adds one 5 mm cell', () => {
    const result = layout(
      document(paragraph(words(20)) + paragraph('мама')),
      { pageGeometry: { ...A5 } },
      notebookAsset(),
    );
    const baselines = [
      ...new Set(
        result.pages[0]!.glyphs.map((glyph) =>
          Number(handwritingBaseline(glyph).toFixed(6)),
        ),
      ),
    ];

    const firstParagraph = baselines.slice(0, -1);
    firstParagraph.forEach((baseline, index) =>
      expect(baseline).toBeCloseTo(10 * (index + 1), 6),
    );
    expect(baselines.at(-1)).toBeCloseTo(10 * baselines.length + 5, 6);
  });

  it('ignores the Word font size', () => {
    const big = layout(
      document(
        '<w:p><w:r><w:rPr><w:sz w:val="56"/></w:rPr><w:t>мама</w:t></w:r></w:p>',
      ),
      { pageGeometry: { ...A5 } },
      notebookAsset(),
    );
    const normal = layout(
      document(paragraph('мама')),
      {
        pageGeometry: { ...A5 },
      },
      notebookAsset(),
    );

    expect(big.pages[0]!.glyphs[0]!.heightMm).toBeCloseTo(
      normal.pages[0]!.glyphs[0]!.heightMm,
      6,
    );
  });

  it('shrinks the handwriting when capitals would rise above the line top', () => {
    const asset = notebookAsset();
    const capital = asset.glyphs.find(
      (glyph) => glyph.unicodeSequence === 'Б',
    )!;
    capital.variants[0]!.strokes[0]!.points[1]!.y = 50; // 650 units tall
    const result = layout(
      document(paragraph('Бык')),
      {
        pageGeometry: { ...A5 },
      },
      asset,
    );
    const glyph = result.pages[0]!.glyphs[0]!;

    // ascent 650 units must fit into the 10 mm line → x-height < 5 mm
    expect((650 / 1000) * glyph.heightMm).toBeCloseTo(10, 6);
    expect((300 / 1000) * glyph.heightMm).toBeLessThan(5);
    expect(handwritingBaseline(glyph)).toBeCloseTo(10, 6);
  });

  it('puts as many lines on a page as fit with their descenders', () => {
    const result = layout(
      document(paragraph(words(400))),
      {
        pageGeometry: { ...A5 },
      },
      notebookAsset(),
    );
    const firstPage = result.pages[0]!.glyphs;
    const lowest = Math.max(
      ...firstPage.map(
        (glyph) => handwritingBaseline(glyph) + (150 / 1000) * glyph.heightMm,
      ),
    );

    expect(result.pages.length).toBeGreaterThan(1);
    expect(lowest).toBeLessThanOrEqual(190 + 1e-9);
    // 18 lines: baseline 180 + the «у» tail (2.5 mm) fits, line 19 would not
    expect(Math.max(...firstPage.map(handwritingBaseline))).toBeCloseTo(180, 6);
  });
});

describe('typographic characters from Word', () => {
  const characters = (result: PageLayout) =>
    result.pages.flatMap((page) => page.glyphs.map((glyph) => glyph.character));

  it('writes smart quotes, en dash and ellipsis with plain glyphs', () => {
    const result = layout(document(paragraph('“a” ‘b’ 1–2…')));

    expect(characters(result).join('')).toBe('"a"\'b\'1-2...');
  });

  it('keeps a typographic character the handwriting has', () => {
    const asset = createPrototypeHandwritingAsset();
    const quote = asset.glyphs.find((glyph) => glyph.unicodeSequence === '"')!;
    asset.glyphs.push({ ...quote, unicodeSequence: '“' });

    const result = layout(document(paragraph('“a')), {}, asset);

    expect(characters(result)).toEqual(['“', 'a']);
  });

  it('does not touch characters that have their own cells', () => {
    const result = layout(document(paragraph('«a» — b')));

    expect(characters(result)).toEqual(['«', 'a', '»', '—', 'b']);
  });

  it('writes code with the 5.0 symbols', () => {
    const code = 'for (i = 0; i < n; i++) { a[i] ^= ~b | c; } $x `y`';

    expect(() => layout(document(paragraph(code)))).not.toThrow();
  });

  it('names the missing character for a handwriting from an older template', () => {
    const asset = createPrototypeHandwritingAsset();
    asset.glyphs = asset.glyphs.filter((glyph) =>
      BASE_HANDWRITING_CHARACTERS.includes(glyph.unicodeSequence),
    );

    const result = layout(document(paragraph('if (a) { b }')), {}, asset);

    // the order is written; the operator sees which characters were replaced
    expect(result.warnings).toContainEqual(
      expect.objectContaining({
        code: 'MISSING_GLYPHS_REPLACED',
        parameters: expect.objectContaining({
          characters: expect.stringContaining('«{» U+007B'),
        }),
      }),
    );
  });
});
