import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import { MEDIA_PAGE_GEOMETRY } from '../document-processing/paper-size.js';
import { CompilationError } from './compilation-errors.js';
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
    expect(result.pages[0]?.glyphs[0]?.xMm).toBeCloseTo(0, 6);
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

    expect(result.pages[0]?.glyphs[0]?.xMm).toBeCloseTo(10.001 - 4.992, 2);
  });

  it('a negative indent stops at the left edge', () => {
    const result = layout(document(paragraph('А', '<w:ind w:left="-567"/>')), {
      pageGeometry: { ...A5 },
    });

    expect(result.pages[0]?.glyphs[0]?.xMm).toBeCloseTo(0, 6);
  });

  it('a landscape document still becomes a portrait A5 page', () => {
    const result = layout(document(paragraph('А'), true), {
      pageGeometry: { ...A5 },
    });

    expect(result.pages[0]?.sizeMm).toEqual({ width: 135, height: 190 });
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

    let error: unknown;
    try {
      layout(document(paragraph('if (a) { b }')), {}, asset);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(CompilationError);
    expect((error as CompilationError).code).toBe('MISSING_GLYPH');
    expect((error as CompilationError).sourceReference).toContain('«{» U+007B');
  });
});
