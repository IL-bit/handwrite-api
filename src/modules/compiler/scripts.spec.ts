import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import type {
  CompilationInput,
  HandwritingGlyph,
  HandwritingGlyphVariant,
  LayoutGlyph,
  NormalizedTextRun,
} from './compilation.types.js';
import { DEFAULT_COMPILER_CONFIGURATION } from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { cursiveFormVariant } from './handwriting/cursive.js';
import { parseHandwritingAsset } from './handwriting/handwriting-engine.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';
import {
  PageLayoutEngine,
  SCRIPT_SCALE,
  SUBSCRIPT_DROP,
} from './layout/page-layout.engine.js';

function docx(paragraphs: string): ValidatedDocx {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs}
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
    contentCategories: ['MAIN_TEXT'],
    handwritingProfileId: 'profile-1',
    handwritingAsset: { id: 'asset-1', version: 1, sha256: 'b'.repeat(64) },
    toolsByCategory: { MAIN_TEXT: 'tool-main' },
    density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
    compilerConfiguration: { id: 'config-2', version: 2, checksum: 'c' },
    createdAt: '2026-11-18T00:00:00.000Z',
  };
}

function runs(paragraphs: string): NormalizedTextRun[] {
  return new DocumentNormalizer()
    .normalize(docx(paragraphs), 'a'.repeat(64))
    .sections[0]!.blocks.flatMap((block) =>
      'runs' in block ? block.runs : [],
    );
}

function layout(paragraphs: string): LayoutGlyph[] {
  const normalized = new DocumentNormalizer().normalize(
    docx(paragraphs),
    'a'.repeat(64),
  );
  return new PageLayoutEngine()
    .layout(
      normalized,
      createPrototypeHandwritingAsset(),
      DEFAULT_COMPILER_CONFIGURATION,
      input(),
      false,
    )
    .pages.flatMap((page) => page.glyphs);
}

const run = (text: string, vertAlign?: string) =>
  `<w:r>${vertAlign === undefined ? '' : `<w:rPr><w:vertAlign w:val="${vertAlign}"/></w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;

describe('powers and indices', () => {
  it('reads Word superscript and subscript runs', () => {
    expect(
      runs(
        `<w:p>${run('x')}${run('2', 'superscript')}${run('a')}${run('n', 'subscript')}</w:p>`,
      ).map((item) => [item.text, item.verticalAlign]),
    ).toEqual([
      ['x', undefined],
      ['2', 'superscript'],
      ['a', undefined],
      ['n', 'subscript'],
    ]);
  });

  it('turns Unicode ² and ₁ into the client’s own digits above or below', () => {
    expect(
      runs(`<w:p>${run('x²+y¹⁰ = a₁')}</w:p>`).map((item) => [
        item.text,
        item.verticalAlign,
      ]),
    ).toEqual([
      ['x', undefined],
      ['2', 'superscript'],
      ['+y', undefined],
      ['10', 'superscript'],
      [' = a', undefined],
      ['1', 'subscript'],
    ]);
  });

  it('writes a power smaller and higher, an index smaller and a bit lower', () => {
    const glyphs = layout(
      `<w:p>${run('x')}${run('2', 'superscript')}${run('a')}${run('1', 'subscript')}</w:p>`,
    );
    const [x, power, a, index] = glyphs;
    expect(power!.heightMm).toBeCloseTo(x!.heightMm * SCRIPT_SCALE, 9);
    expect(index!.heightMm).toBeCloseTo(a!.heightMm * SCRIPT_SCALE, 9);
    // em box of the power: from the top of the line's em box
    expect(power!.baselineYMm - power!.heightMm).toBeCloseTo(
      x!.baselineYMm - x!.heightMm,
      9,
    );
    expect(index!.baselineYMm - a!.baselineYMm).toBeCloseTo(
      SUBSCRIPT_DROP * a!.heightMm,
      9,
    );
    // the line itself keeps one baseline
    expect(x!.baselineYMm).toBe(a!.baselineYMm);
  });
});

describe('«пропись» samples of HW-SFF-7.0-C', () => {
  const sample = (
    id: string,
    entry: boolean,
    exit: boolean,
  ): HandwritingGlyphVariant => ({
    id,
    strokes: [
      {
        closed: false,
        points: [
          { x: 0, y: 714 },
          { x: 200, y: 470 },
          { x: 400, y: 714 },
        ],
      },
    ],
    cursive: {
      form: 'free',
      ...(entry ? { entry: { x: 0, y: 714 } } : {}),
      ...(exit ? { exit: { x: 400, y: 714 } } : {}),
    },
  });
  const glyph: HandwritingGlyph = {
    unicodeSequence: 'б',
    advanceWidth: 520,
    boundingBox: { minX: 0, minY: 470, maxX: 400, maxY: 714 },
    variants: [sample('cursive', true, true), sample('cursive-2', true, false)],
  };

  it('accepts a free form with either join missing', () => {
    const asset = createPrototypeHandwritingAsset();
    expect(() =>
      parseHandwritingAsset({
        ...asset,
        glyphs: [
          ...asset.glyphs.filter((item) => item.unicodeSequence !== 'б'),
          glyph,
        ],
      }),
    ).not.toThrow();
  });

  it('takes either sample, but one with a tail when the word goes on', () => {
    expect(
      [0, 1].map((pick) => cursiveFormVariant(glyph, true, false, pick)?.id),
    ).toEqual(['cursive', 'cursive-2']);
    expect(
      [0, 1].map((pick) => cursiveFormVariant(glyph, true, true, pick)?.id),
    ).toEqual(['cursive', 'cursive']);
  });
});
