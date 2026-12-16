import { BOT_MESSAGES } from '../bot/bot.constants.js';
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
import {
  measureHand,
  wordLineMetrics,
  WORD_X_HEIGHT_SHARE,
} from './layout/notebook-grid.js';
import {
  PageLayoutEngine,
  WORD_GAP_SPREAD,
  WORD_GAP_X_HEIGHTS,
} from './layout/page-layout.engine.js';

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
      'runs' in block ? block.runs : [],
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

/** Sizes of the prototype hand writing `text` on a line `lineMm` tall. */
function fit(text: string, lineMm: number) {
  return wordLineMetrics(
    measureHand(createPrototypeHandwritingAsset(), false, [...text]),
    lineMm,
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

  it('is the scale the bot tells the client in notebook cells', () => {
    const line = BOT_MESSAGES.WORD_GUIDE.split('\n').find((text) =>
      text.includes('Размер шрифта на листе'),
    );
    const pairs = [
      ...(line ?? '').matchAll(/(\d+) pt — (\d+(?:,\d+)?) клет/gu),
    ].map(([, pt, cells]) => [Number(pt), Number(cells?.replace(',', '.'))]);

    expect(pairs.length).toBeGreaterThanOrEqual(5);
    for (const [pt, cells] of pairs) {
      // a notebook cell is 5 mm
      expect(lineHeightForFontSizeMm(pt!, DEFAULT_TYPOGRAPHY) / 5).toBeCloseTo(
        cells!,
        6,
      );
    }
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
  it('leaves about one and a half lowercase letters between words', () => {
    const second = (text: string) =>
      layout(document(`<w:p>${sized(28, text)}</w:p>`)).pages[0]!.glyphs.filter(
        (glyph) => glyph.character === 'а',
      )[1]!.xMm;
    const gapMm = second('а а') - second('аа');
    // each gap is the hand's usual one, a share wider or narrower
    const usualMm = WORD_GAP_X_HEIGHTS * fit('а', 10).xHeightMm;
    expect(gapMm).toBeGreaterThanOrEqual(usualMm * (1 - WORD_GAP_SPREAD));
    expect(gapMm).toBeLessThanOrEqual(usualMm * (1 + WORD_GAP_SPREAD));
  });
  it('sizes the hand by its ink: lowercase letters in Word proportion to the line', () => {
    const glyphs = layout(document(`<w:p>${sized(28, 'аа')}</w:p>`)).pages[0]!
      .glyphs;
    const hand = measureHand(createPrototypeHandwritingAsset(), false, ['а']);
    const xHeightMm = (hand.xHeight / hand.units) * glyphs[0]!.heightMm;
    expect(xHeightMm).toBeCloseTo(WORD_X_HEIGHT_SHARE * 10, 6);
  });

  it('writes 14 pt text with a 10 mm line (two notebook cells)', () => {
    const xml = document(
      `<w:p>${sized(28, 'А')}</w:p><w:p>${sized(28, 'А')}</w:p>`,
    );
    const glyphs = layout(xml).pages[0]!.glyphs;
    const [first, second] = baselines(glyphs);
    expect(glyphs[0]?.heightMm).toBeCloseTo(fit('А', 10).emMm, 6);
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
    const small14 = fit('А Б', 10);
    const large22 = fit('А Б', 110 / 7);
    expect(small?.heightMm).toBeCloseTo(small14.emMm, 6);
    expect(large?.heightMm).toBeCloseTo(large22.emMm, 6);
    expect(large!.heightMm / small!.heightMm).toBeCloseTo(22 / 14, 6);
    // both sit on one baseline, placed under the 22 pt ascent
    expect(small?.baselineYMm).toBe(large?.baselineYMm);
    expect(first).toBeCloseTo(
      1134 / 56.6929133858 + large22.emBottomOffsetMm,
      6,
    );
    // 22 pt line (110/7 mm) + 14 pt paragraph spacing (3 mm)
    expect(second! - first!).toBeCloseTo(
      110 / 7 + 3 + small14.emBottomOffsetMm - large22.emBottomOffsetMm,
      6,
    );
  });

  it('writes text smaller than 8 pt as 8 pt and warns', () => {
    const result = layout(document(`<w:p>${sized(12, 'А')}</w:p>`));
    expect(result.pages[0]?.glyphs[0]?.heightMm).toBeCloseTo(
      fit('А', 5).emMm,
      6,
    );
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

describe('gaps between words', () => {
  it('are never two alike, and keep near the usual gap', () => {
    const glyphs = layout(
      document(
        `<w:p>${sized(28, Array.from({ length: 12 }, () => 'а').join(' '))}</w:p>`,
      ),
    ).pages[0]!.glyphs;
    const line = glyphs.filter(
      (glyph) => glyph.baselineYMm === glyphs[0]!.baselineYMm,
    );
    const gaps = line
      .slice(1)
      .map((glyph, index) => glyph.xMm - line[index]!.xMm);
    expect(new Set(gaps.map((gap) => gap.toFixed(3))).size).toBeGreaterThan(
      gaps.length / 2,
    );
    const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    for (const gap of gaps) {
      expect(gap).toBeGreaterThan(mean * (1 - 2 * WORD_GAP_SPREAD));
      expect(gap).toBeLessThan(mean * (1 + 2 * WORD_GAP_SPREAD));
    }
  });
});
