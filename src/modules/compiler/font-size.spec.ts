import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import type {
  CompilationInput,
  CompilerConfiguration,
  LayoutGlyph,
  NormalizedTextRun,
} from './compilation.types.js';
import {
  configurationChecksum,
  DEFAULT_COMPILER_CONFIGURATION,
  DEFAULT_TYPOGRAPHY,
  lineHeightForFontSizeMm,
  parseCompilerConfiguration,
} from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';

function docx(documentXml: string, stylesXml?: string): ValidatedDocx {
  const parts = new Map([['word/document.xml', Buffer.from(documentXml)]]);
  if (stylesXml !== undefined) {
    parts.set('word/styles.xml', Buffer.from(stylesXml));
  }
  return { parts, entryCount: 3, uncompressedBytes: documentXml.length };
}

function document(paragraphs: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701"/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"/>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:sz w:val="44"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:basedOn w:val="Heading1"/>
  </w:style>
  <w:style w:type="character" w:styleId="Big"><w:rPr><w:sz w:val="32"/></w:rPr></w:style>
</w:styles>`;

function input(): CompilationInput {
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
    compilerConfiguration: { id: 'config-2', version: 2, checksum: 'c' },
    createdAt: '2026-11-18T00:00:00.000Z',
  };
}

function runs(xml: string, styles?: string): NormalizedTextRun[] {
  return new DocumentNormalizer()
    .normalize(docx(xml, styles), 'a'.repeat(64))
    .sections[0]!.blocks.flatMap((block) =>
      block.kind === 'explicitPageBreak' ? [] : block.runs,
    );
}

function withoutTypography(): CompilerConfiguration {
  const copy: CompilerConfiguration = { ...DEFAULT_COMPILER_CONFIGURATION };
  delete copy.typography;
  return copy;
}

function layout(
  xml: string,
  configuration: CompilerConfiguration = DEFAULT_COMPILER_CONFIGURATION,
) {
  const normalized = new DocumentNormalizer().normalize(
    docx(xml),
    'a'.repeat(64),
  );
  return new PageLayoutEngine().layout(
    normalized,
    createPrototypeHandwritingAsset(),
    configuration,
    input(),
    false,
  );
}

function baselines(glyphs: LayoutGlyph[]): number[] {
  return [...new Set(glyphs.map((glyph) => glyph.baselineYMm))].sort(
    (a, b) => a - b,
  );
}

const sized = (halfPoints: number, text: string) =>
  `<w:r><w:rPr><w:sz w:val="${halfPoints}"/></w:rPr><w:t>${text}</w:t></w:r>`;

describe('text size scale', () => {
  it.each([
    [6, 5],
    [8, 5],
    [11, 7.5],
    [12, 25 / 3],
    [14, 10],
    [16, 80 / 7],
    [22, 110 / 7],
    [28, 20],
    [100, (10 * 72) / 14],
  ])('%s pt → line %s mm', (pt, mm) => {
    expect(lineHeightForFontSizeMm(pt, DEFAULT_TYPOGRAPHY)).toBeCloseTo(mm, 6);
  });

  it('matches the checksum of migration compiler-config-v2', () => {
    expect(configurationChecksum(DEFAULT_COMPILER_CONFIGURATION)).toBe(
      '9a7d1065c9337f83354e4e69c590d5822b573756da92a50e7876a0a7edebe677',
    );
  });

  it('accepts v1 without typography and rejects an inconsistent scale', () => {
    const v1 = withoutTypography();
    expect(parseCompilerConfiguration(v1).typography).toBeUndefined();
    expect(() =>
      parseCompilerConfiguration({
        ...DEFAULT_COMPILER_CONFIGURATION,
        typography: { ...DEFAULT_TYPOGRAPHY, minFontSizePt: 20 },
      }),
    ).toThrow('INVALID_COMPILER_CONFIGURATION');
  });
});

describe('text size from DOCX (w:sz)', () => {
  it('resolves direct, character style, paragraph style chain and docDefaults', () => {
    const xml = document(
      [
        `<w:p>${sized(28, 'А')}</w:p>`,
        '<w:p><w:r><w:rPr><w:rStyle w:val="Big"/></w:rPr><w:t>А</w:t></w:r></w:p>',
        '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>А</w:t></w:r></w:p>',
        '<w:p><w:r><w:t>А</w:t></w:r></w:p>',
      ].join(''),
    );
    expect(runs(xml, STYLES).map((run) => run.fontSizePt)).toEqual([
      14, 16, 22, 12,
    ]);
  });

  it('leaves the size undefined when nothing declares it', () => {
    const xml = document('<w:p><w:r><w:t>А</w:t></w:r></w:p>');
    expect(runs(xml)[0]?.fontSizePt).toBeUndefined();
  });
});

describe('layout by text size', () => {
  it('writes 14 pt text with a 10 mm line (two notebook cells)', () => {
    const xml = document(
      `<w:p>${sized(28, 'А')}</w:p><w:p>${sized(28, 'А')}</w:p>`,
    );
    const glyphs = layout(xml).pages[0]!.glyphs;
    const [first, second] = baselines(glyphs);
    expect(glyphs[0]?.heightMm).toBeCloseTo(7, 6);
    // line 10 mm + paragraph spacing 3 mm
    expect(second! - first!).toBeCloseTo(13, 6);
  });

  it('sizes a mixed line by its largest text', () => {
    const xml = document(
      `<w:p>${sized(28, 'А ')}${sized(44, 'Б')}</w:p><w:p>${sized(28, 'А')}</w:p>`,
    );
    const glyphs = layout(xml).pages[0]!.glyphs;
    const [first, second] = baselines(glyphs);
    const small = glyphs.find((glyph) => glyph.character === 'А');
    const large = glyphs.find((glyph) => glyph.character === 'Б');
    expect(small?.heightMm).toBeCloseTo(7, 6);
    expect(large?.heightMm).toBeCloseTo(11, 6);
    // both sit on one baseline, placed under the 22 pt ascent
    expect(small?.baselineYMm).toBe(large?.baselineYMm);
    expect(first).toBeCloseTo(1134 / 56.6929133858 + 11, 6);
    // 22 pt line (110/7 mm) + 14 pt paragraph spacing (3 mm)
    expect(second! - first!).toBeCloseTo(110 / 7 + 3 + 7 - 11, 6);
  });

  it('writes text smaller than 8 pt as 8 pt and warns', () => {
    const result = layout(document(`<w:p>${sized(12, 'А')}</w:p>`));
    expect(result.pages[0]?.glyphs[0]?.heightMm).toBeCloseTo(3.5, 6);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'FONT_SIZE_CLAMPED',
          parameters: { declaredPt: 6, usedPt: 8 },
        }),
      ]),
    );
  });

  it('keeps the fixed v1 size when the configuration has no typography', () => {
    const v1 = withoutTypography();
    const xml = document(
      `<w:p>${sized(44, 'А')}</w:p><w:p>${sized(44, 'А')}</w:p>`,
    );
    const glyphs = layout(xml, v1).pages[0]!.glyphs;
    const [first, second] = baselines(glyphs);
    expect(glyphs[0]?.heightMm).toBe(5);
    expect(second! - first!).toBeCloseTo(7 + 3, 6);
  });

  it('moves a line that does not fit to the next page', () => {
    const paragraphs = Array.from(
      { length: 40 },
      () => `<w:p>${sized(28, 'А')}</w:p>`,
    ).join('');
    const pages = layout(document(paragraphs)).pages;
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      for (const glyph of page.glyphs) {
        expect(glyph.baselineYMm).toBeLessThanOrEqual(297 - 20 + 1e-9);
      }
    }
    expect(pages.every((page) => page.glyphs.length > 0)).toBe(true);
  });
});
