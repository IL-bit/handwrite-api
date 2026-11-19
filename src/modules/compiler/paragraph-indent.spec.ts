import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import type { CompilationInput, LayoutGlyph } from './compilation.types.js';
import { DEFAULT_COMPILER_CONFIGURATION } from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';

const MM_PER_TWIP = 1 / 56.6929133858;

function docx(documentXml: string, stylesXml?: string): ValidatedDocx {
  const parts = new Map([['word/document.xml', Buffer.from(documentXml)]]);
  if (stylesXml !== undefined) {
    parts.set('word/styles.xml', Buffer.from(stylesXml));
  }
  return { parts, entryCount: 3, uncompressedBytes: documentXml.length };
}

function document(paragraphs: string, leftMarginTwips = 1701): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="${leftMarginTwips}"/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults><w:pPrDefault><w:pPr><w:ind w:left="0"/></w:pPr></w:pPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:pPr><w:ind w:firstLine="709"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Quote">
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:ind w:left="1134"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="List">
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:ind w:left="567" w:hanging="283"/></w:pPr>
  </w:style>
</w:styles>`;

function input(plotterLeftMm?: number): CompilationInput {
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
    contentCategories: ['MAIN_TEXT', 'HEADINGS'],
    handwritingProfileId: 'profile-1',
    handwritingAsset: { id: 'asset-1', version: 1, sha256: 'b'.repeat(64) },
    toolsByCategory: { MAIN_TEXT: 'tool-main', HEADINGS: 'tool-heading' },
    density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
    compilerConfiguration: { id: 'config-1', version: 1, checksum: 'c' },
    ...(plotterLeftMm === undefined
      ? {}
      : {
          plotterMarginsMm: {
            top: 22,
            right: 5,
            bottom: 5,
            left: plotterLeftMm,
          },
        }),
    createdAt: '2026-11-17T00:00:00.000Z',
  };
}

function layout(
  xml: string,
  styles?: string,
  plotterLeftMm?: number,
): LayoutGlyph[] {
  const normalized = new DocumentNormalizer().normalize(
    docx(xml, styles),
    'a'.repeat(64),
  );
  return new PageLayoutEngine()
    .layout(
      normalized,
      createPrototypeHandwritingAsset(),
      DEFAULT_COMPILER_CONFIGURATION,
      input(plotterLeftMm),
      false,
    )
    .pages.flatMap((page) => page.glyphs);
}

const PROTOTYPE_MIN_X = new Map(
  createPrototypeHandwritingAsset().glyphs.map((glyph) => [
    glyph.unicodeSequence,
    glyph.boundingBox.minX,
  ]),
);

/**
 * Left edge of the ink of the first glyph on every distinct baseline, top
 * to bottom: letters are set by their ink, not by their template cell.
 */
function lineStarts(glyphs: LayoutGlyph[]): number[] {
  const starts = new Map<number, number>();
  for (const glyph of glyphs) {
    const inkLeft =
      glyph.xMm +
      ((PROTOTYPE_MIN_X.get(glyph.character) ?? 0) * glyph.heightMm) / 1000;
    const current = starts.get(glyph.baselineYMm);
    if (current === undefined || inkLeft < current) {
      starts.set(glyph.baselineYMm, inkLeft);
    }
  }
  return [...starts.entries()].sort(([a], [b]) => a - b).map(([, x]) => x);
}

const LONG_TEXT = Array.from({ length: 30 }, () => 'А Б').join(' ');

describe('paragraph indentation (w:ind)', () => {
  it('reads direct, style-inherited and hanging indents', () => {
    const normalized = new DocumentNormalizer().normalize(
      docx(
        document(
          [
            '<w:p><w:r><w:t>А</w:t></w:r></w:p>',
            '<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>А</w:t></w:r></w:p>',
            '<w:p><w:pPr><w:pStyle w:val="List"/></w:pPr><w:r><w:t>А</w:t></w:r></w:p>',
            '<w:p><w:pPr><w:ind w:left="0" w:firstLine="0"/></w:pPr><w:r><w:t>А</w:t></w:r></w:p>',
          ].join(''),
        ),
        STYLES,
      ),
      'a'.repeat(64),
    );
    const indents = normalized.sections[0]?.blocks.map((block) =>
      block.kind === 'explicitPageBreak' ? null : (block.indentMm ?? null),
    );
    expect(indents).toEqual([
      { leftMm: 0, firstLineMm: 12.506 },
      { leftMm: 20.003, firstLineMm: 12.506 },
      { leftMm: 10.001, firstLineMm: -4.992 },
      null,
    ]);
  });

  it('indents the first line only and wraps to the left indent', () => {
    const xml = document(
      `<w:p><w:pPr><w:ind w:left="567" w:firstLine="709"/></w:pPr><w:r><w:t>${LONG_TEXT}</w:t></w:r></w:p>`,
    );
    const starts = lineStarts(layout(xml));
    const margin = 1701 * MM_PER_TWIP;
    expect(starts.length).toBeGreaterThan(1);
    expect(starts[0]).toBeCloseTo(margin + (567 + 709) * MM_PER_TWIP, 3);
    for (const start of starts.slice(1)) {
      expect(start).toBeCloseTo(margin + 567 * MM_PER_TWIP, 3);
    }
  });

  it('measures the indent from the effective margin, not from the sheet edge', () => {
    // Word margin 10 mm, clamps 15 mm → text column starts at 15 mm,
    // the 1 cm indent puts the first glyph at 25 mm.
    const xml = document(
      '<w:p><w:pPr><w:ind w:left="567"/></w:pPr><w:r><w:t>А</w:t></w:r></w:p>',
      567,
    );
    expect(lineStarts(layout(xml, undefined, 15))[0]).toBeCloseTo(
      15 + 567 * MM_PER_TWIP,
      3,
    );
  });

  it('never moves text under the clamps with a negative indent', () => {
    const xml = document(
      '<w:p><w:pPr><w:ind w:left="-1134"/></w:pPr><w:r><w:t>А</w:t></w:r></w:p>',
      567,
    );
    expect(lineStarts(layout(xml, undefined, 15))[0]).toBeCloseTo(15, 6);
  });

  it('overlaps the 15 mm clamp strip with the Word left margin', () => {
    const paragraph = '<w:p><w:r><w:t>А</w:t></w:r></w:p>';
    // Word 30 mm → 30 mm (not 45); Word 10 mm → 15 mm.
    expect(
      lineStarts(layout(document(paragraph, 1701), undefined, 15))[0],
    ).toBeCloseTo(1701 * MM_PER_TWIP, 3);
    expect(
      lineStarts(layout(document(paragraph, 567), undefined, 15))[0],
    ).toBeCloseTo(15, 6);
  });
});

describe('paragraph alignment (w:jc)', () => {
  const BOXES = new Map(
    createPrototypeHandwritingAsset().glyphs.map((glyph) => [
      glyph.unicodeSequence,
      glyph.boundingBox,
    ]),
  );
  const inkSpan = (glyphs: LayoutGlyph[]) => ({
    left: Math.min(
      ...glyphs.map(
        (g) =>
          g.xMm + ((BOXES.get(g.character)?.minX ?? 0) * g.heightMm) / 1000,
      ),
    ),
    right: Math.max(
      ...glyphs.map(
        (g) =>
          g.xMm + ((BOXES.get(g.character)?.maxX ?? 0) * g.heightMm) / 1000,
      ),
    ),
  });
  const paragraph = (jc: string) =>
    document(
      `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r><w:t>АБ АБ</w:t></w:r></w:p>`,
    );
  const columnLeft = 1701 * MM_PER_TWIP;
  const columnRight = 210 - 567 * MM_PER_TWIP;

  it('centres a centred paragraph in the text column', () => {
    const span = inkSpan(layout(paragraph('center')));
    expect(span.left - columnLeft).toBeCloseTo(columnRight - span.right, 1);
  });

  it('writes right-aligned text up to the right margin', () => {
    for (const jc of ['right', 'end']) {
      expect(inkSpan(layout(paragraph(jc))).right).toBeCloseTo(columnRight, 1);
    }
  });

  it('writes justified text from the left', () => {
    for (const jc of ['both', 'distribute']) {
      expect(inkSpan(layout(paragraph(jc))).left).toBeCloseTo(columnLeft, 3);
    }
  });

  it('centres every line of a wrapped centred paragraph', () => {
    const glyphs = layout(
      document(
        `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${LONG_TEXT}</w:t></w:r></w:p>`,
      ),
    );
    const lines = new Map<number, LayoutGlyph[]>();
    for (const glyph of glyphs) {
      lines.set(glyph.baselineYMm, [
        ...(lines.get(glyph.baselineYMm) ?? []),
        glyph,
      ]);
    }
    expect(lines.size).toBeGreaterThan(1);
    for (const line of lines.values()) {
      const span = inkSpan(line);
      expect(span.left).toBeGreaterThanOrEqual(columnLeft - 0.05);
      expect(span.right).toBeLessThanOrEqual(columnRight + 0.05);
    }
    const last = inkSpan([...lines.values()].at(-1)!);
    expect(last.left - columnLeft).toBeCloseTo(columnRight - last.right, 1);
  });
});
