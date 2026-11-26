import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import type {
  CompilationInput,
  Polyline,
  StrokeGroup,
} from './compilation.types.js';
import {
  DEFAULT_COMPILER_CONFIGURATION,
  parseCompilerConfiguration,
  sha256,
} from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';
import { loadSystemHandwritingAsset } from './handwriting/system-handwriting-assets.js';
import {
  HandwritingEngine,
  parseHandwritingAsset,
} from './handwriting/handwriting-engine.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';
import { PathOptimizer, strokeLength } from './toolpath/path-optimizer.js';
import { ToolpathGenerator } from './toolpath/toolpath-generator.js';
import { SvgPreviewGenerator } from './preview/svg-preview.generator.js';
import { createTestPlotterProfile } from '../../../test/fixtures/plotter-profile.js';
import { GCodeGenerator } from '../production/gcode/gcode-generator.js';
import { GCodeParser } from '../production/gcode/gcode-parser.js';
import { GCodeValidator } from '../production/gcode/gcode-validator.js';
import { WorkspaceValidator } from '../production/workspace-validator.js';

function docx(documentXml: string): ValidatedDocx {
  return {
    parts: new Map([['word/document.xml', Buffer.from(documentXml)]]),
    entryCount: 3,
    uncompressedBytes: Buffer.byteLength(documentXml),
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
    parserVersion: 'docx-normalizer-v1',
    renderer: { name: 'test', version: '1' },
    pageCount: 2,
    paperSizes: [],
    contentCategories: ['MAIN_TEXT', 'HEADINGS', 'EMPHASIS'],
    handwritingProfileId: 'profile-1',
    handwritingAsset: { id: 'asset-1', version: 1, sha256: 'b'.repeat(64) },
    toolsByCategory: {
      MAIN_TEXT: 'tool-main',
      HEADINGS: 'tool-heading',
      EMPHASIS: 'tool-emphasis',
    },
    density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
    compilerConfiguration: {
      id: 'config-1',
      version: 1,
      checksum: 'c'.repeat(64),
    },
    createdAt: '2026-11-10T00:00:00.000Z',
  };
}

const SAMPLE_DOCX = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>А Б</w:t></w:r></w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t><w:br w:type="page"/><w:t>World</w:t></w:r>
    </w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`;

describe('compiler prototype pipeline', () => {
  it('compiles representative Inter and Montserrat text through validated NC', () => {
    const representative =
      'Аа Бб Ёё Ңң Өө Үү Inter Montserrat 0123456789.,!?+-=№';
    const xml = SAMPLE_DOCX.replace('А Б', representative).replace(
      '<w:p>\n      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>\n      <w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t><w:br w:type="page"/><w:t>World</w:t></w:r>\n    </w:p>',
      '',
    );
    const normalized = new DocumentNormalizer().normalize(
      docx(xml),
      'a'.repeat(64),
    );
    const previews: string[] = [];
    for (const code of ['INTER', 'MONTSERRAT'] as const) {
      const { asset } = loadSystemHandwritingAsset(code);
      const layout = new PageLayoutEngine().layout(
        normalized,
        asset,
        DEFAULT_COMPILER_CONFIGURATION,
        input(),
        false,
      );
      const groups = new HandwritingEngine().vectorize(
        layout,
        asset,
        'system-font-golden',
      );
      expect(groups.flatMap(({ strokes }) => strokes).length).toBeGreaterThan(
        0,
      );
      const optimized = new PathOptimizer().optimize(
        groups,
        DEFAULT_COMPILER_CONFIGURATION.optimizer.operationBudget,
      );
      const toolpath = new ToolpathGenerator().generate(
        optimized.groups,
        layout.pages.length,
        optimized.idleBeforeMm,
        optimized.operations,
        DEFAULT_COMPILER_CONFIGURATION,
      );
      expect(
        toolpath.commands.filter(({ kind }) => kind === 'PEN_UP').length,
      ).toBe(
        toolpath.commands.filter(({ kind }) => kind === 'PEN_DOWN').length,
      );
      const profile = createTestPlotterProfile();
      const nc = new GCodeGenerator().generate(toolpath.commands, profile);
      const expectedDrawPoints: Array<Array<{ xMm: number; yMm: number }>> = [];
      let stroke: Array<{ xMm: number; yMm: number }> | null = null;
      let current: { xMm: number; yMm: number } | null = null;
      for (const command of toolpath.commands) {
        if (command.kind === 'MOVE_RAPID') current = command.point;
        else if (command.kind === 'PEN_DOWN' && current !== null)
          stroke = [current];
        else if (command.kind === 'MOVE_DRAW') {
          stroke?.push(command.point);
          current = command.point;
        } else if (command.kind === 'PEN_UP' && stroke !== null) {
          expectedDrawPoints.push(stroke);
          stroke = null;
        }
      }
      expect(() =>
        new GCodeValidator(
          new GCodeParser(),
          new WorkspaceValidator(),
        ).validate(
          nc,
          profile,
          profile.supportedMediaPlacements[0]!,
          expectedDrawPoints,
          1_000_000,
          50_000_000,
        ),
      ).not.toThrow();
      previews.push(
        new SvgPreviewGenerator().generate(
          layout.pages[0]!,
          optimized.groups,
          DEFAULT_COMPILER_CONFIGURATION,
        ),
      );
    }
    expect(sha256(previews[0]!)).not.toBe(sha256(previews[1]!));
  });

  it('normalizes, lays out, vectorizes and previews a supported DOCX deterministically', () => {
    const normalizer = new DocumentNormalizer();
    const normalized = normalizer.normalize(docx(SAMPLE_DOCX), 'a'.repeat(64));
    expect(normalized.sections[0]?.blocks.map((block) => block.kind)).toEqual([
      'paragraph',
      'heading',
      'explicitPageBreak',
      'heading',
    ]);
    expect(normalized.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'FORMATTING_MAPPED_TO_CATEGORY_ONLY' }),
      ]),
    );

    const asset = parseHandwritingAsset(createPrototypeHandwritingAsset());
    const layout = new PageLayoutEngine().layout(
      normalized,
      asset,
      DEFAULT_COMPILER_CONFIGURATION,
      input(),
      false,
    );
    expect(layout.pages).toHaveLength(2);
    expect(
      layout.pages
        .flatMap((page) => page.glyphs)
        .map((glyph) => glyph.character)
        .join(''),
    ).toBe('АБHelloWorld');
    const handwriting = new HandwritingEngine();
    const first = handwriting.vectorize(layout, asset, 'fixed-seed');
    const second = handwriting.vectorize(layout, asset, 'fixed-seed');
    expect(second).toEqual(first);

    const optimizer = new PathOptimizer().optimize(
      first,
      DEFAULT_COMPILER_CONFIGURATION.optimizer.operationBudget,
    );
    expect(optimizer.idleAfterMm).toBeLessThanOrEqual(optimizer.idleBeforeMm);
    const toolpath = new ToolpathGenerator().generate(
      optimizer.groups,
      layout.pages.length,
      optimizer.idleBeforeMm,
      optimizer.operations,
      DEFAULT_COMPILER_CONFIGURATION,
    );
    expect(toolpath.statistics.strokeCount).toBeGreaterThan(0);
    expect(toolpath.commands.at(-1)?.kind).toBe('PEN_UP');
    const preview = new SvgPreviewGenerator().generate(
      layout.pages[0]!,
      optimizer.groups,
      DEFAULT_COMPILER_CONFIGURATION,
    );
    expect(preview).toContain('<svg');
    expect(preview).not.toMatch(/<script|foreignObject|\shref=/iu);
    expect(
      sha256(
        new SvgPreviewGenerator().generate(
          layout.pages[0]!,
          optimizer.groups,
          DEFAULT_COMPILER_CONFIGURATION,
        ),
      ),
    ).toBe(sha256(preview));
  });

  it('lays out Letter and pages without w:pgSz on A4, like the analysis', () => {
    const letter = SAMPLE_DOCX.replace(
      '<w:pgSz w:w="11906" w:h="16838"/>',
      '<w:pgSz w:w="12240" w:h="15840"/>',
    );
    const missing = SAMPLE_DOCX.replace(
      '<w:pgSz w:w="11906" w:h="16838"/>',
      '',
    );
    for (const xml of [letter, missing]) {
      const normalized = new DocumentNormalizer().normalize(
        docx(xml),
        'a'.repeat(64),
      );
      const section = normalized.sections[0];
      expect(section?.paperSizeMm).toEqual({ width: 210, height: 297 });
      expect(() =>
        new PageLayoutEngine().layout(
          normalized,
          createPrototypeHandwritingAsset(),
          DEFAULT_COMPILER_CONFIGURATION,
          input(),
          false,
        ),
      ).not.toThrow('UNSUPPORTED_PAPER_SIZE');
    }
  });

  it('draws a Word table with its borders and column widths', () => {
    // columns 2000 + 4000 twips = 35.28 + 70.56 mm; row 1 at least 600 twips
    const table = SAMPLE_DOCX.replace(
      '<w:p><w:r><w:t>А Б</w:t></w:r></w:p>',
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
        '<w:tr><w:trPr><w:trHeight w:val="600"/></w:trPr><w:tc><w:p><w:r><w:t>Имя</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Балл</w:t></w:r></w:p></w:tc></w:tr>' +
        '<w:tr><w:tc><w:p><w:r><w:t>Аня</w:t></w:r></w:p><w:p><w:r><w:t>Б.</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>5</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    );
    const normalized = new DocumentNormalizer().normalize(
      docx(table),
      'a'.repeat(64),
    );
    const block = normalized.sections[0]!.blocks[0]!;
    if (block.kind !== 'table') throw new Error('table expected');
    expect(
      block.columnsMm.map((width) => Math.round(width * 100) / 100),
    ).toEqual([35.28, 70.56]);
    expect(normalized.warnings).not.toContainEqual(
      expect.objectContaining({ code: 'TABLES_WRITTEN_AS_TEXT' }),
    );

    const layout = new PageLayoutEngine().layout(
      normalized,
      createPrototypeHandwritingAsset(),
      DEFAULT_COMPILER_CONFIGURATION,
      input(),
      false,
    );
    const page = layout.pages[0]!;
    const borders = page.pictures?.find((picture) =>
      picture.id.startsWith('table:'),
    );
    expect(borders).toBeDefined();
    const left = page.printableBounds.minX;
    const verticalXs = new Set(
      borders!.lines
        .filter((line) => line[0]!.xMm === line[1]!.xMm)
        .map((line) => Math.round(line[0]!.xMm * 100) / 100),
    );
    // three vertical borders: left, between the columns, right
    expect([...verticalXs].sort((x, y) => x - y)).toEqual([
      Math.round(left * 100) / 100,
      Math.round((left + 35.28) * 100) / 100,
      Math.round((left + 105.83) * 100) / 100,
    ]);
    const horizontalYs = [
      ...new Set(
        borders!.lines
          .filter((line) => line[0]!.yMm === line[1]!.yMm)
          .map((line) => Math.round(line[0]!.yMm * 100) / 100),
      ),
    ].sort((x, y) => x - y);
    expect(horizontalYs).toHaveLength(3);
    const [rowTop, rowSplit, rowBottom] = horizontalYs as [
      number,
      number,
      number,
    ];
    const glyph = (character: string) =>
      page.glyphs.find((candidate) => candidate.character === character)!;
    // text in its cell: «И» in column 1 row 1, «Б» of «Балл» in column 2
    expect(glyph('И').xMm).toBeGreaterThan(left);
    expect(glyph('И').xMm).toBeLessThan(left + 35.28);
    expect(glyph('л').xMm).toBeGreaterThan(left + 35.28);
    expect(glyph('И').baselineYMm).toBeGreaterThan(rowTop);
    expect(glyph('И').baselineYMm).toBeLessThan(rowSplit);
    // the two paragraphs of a cell are two lines inside the second row
    const nya = glyph('н');
    const dot = glyph('.');
    expect(nya.baselineYMm).toBeGreaterThan(rowSplit);
    expect(dot.baselineYMm).toBeGreaterThan(nya.baselineYMm);
    expect(dot.baselineYMm).toBeLessThanOrEqual(rowBottom);
    expect(rowSplit - rowTop).toBeGreaterThanOrEqual(
      600 / 56.6929133858 - 1e-6,
    );
  });

  it('wraps the text of a narrow cell inside the cell', () => {
    const table = SAMPLE_DOCX.replace(
      '<w:p><w:r><w:t>А Б</w:t></w:r></w:p>',
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="3000"/></w:tblGrid>' +
        '<w:tr><w:tc><w:p><w:r><w:t>АБВ ГДЕ ЖЗИ КЛМ</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Н</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    );
    const layout = new PageLayoutEngine().layout(
      new DocumentNormalizer().normalize(docx(table), 'a'.repeat(64)),
      createPrototypeHandwritingAsset(),
      DEFAULT_COMPILER_CONFIGURATION,
      input(),
      false,
    );
    const page = layout.pages[0]!;
    const right = page.printableBounds.minX + 1200 / 56.6929133858;
    const cellGlyphs = page.glyphs.filter((glyph) => glyph.character !== 'Н');
    for (const glyph of cellGlyphs) expect(glyph.xMm).toBeLessThan(right);
    const lines = new Set(cellGlyphs.map((glyph) => glyph.baselineYMm));
    expect(lines.size).toBeGreaterThan(1);
  });

  it('keeps Word line and paragraph spacing, sized for the handwriting', () => {
    const paragraphs = (pPr: string) =>
      SAMPLE_DOCX.replace(
        '<w:p><w:r><w:t>А Б</w:t></w:r></w:p>',
        `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>А Б В Г Д Е Ж З И К Л М Н О П Р С Т У Ф Х Ц Ч Ш Щ Э Ю Я А Б В Г Д Е Ж З И К Л М Н О П Р С Т</w:t></w:r></w:p>` +
          `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>Б</w:t></w:r></w:p>`,
      ).replace(
        /<w:p>\s*<w:pPr><w:pStyle w:val="Heading1"\/>[\s\S]*?<\/w:p>/u,
        '',
      );
    const lineTops = (pPr: string) => {
      const layout = new PageLayoutEngine().layout(
        new DocumentNormalizer().normalize(
          docx(paragraphs(pPr)),
          'a'.repeat(64),
        ),
        createPrototypeHandwritingAsset(),
        DEFAULT_COMPILER_CONFIGURATION,
        input(),
        false,
      );
      return [
        ...new Set(layout.pages[0]!.glyphs.map((glyph) => glyph.baselineYMm)),
      ].sort((x, y) => x - y);
    };
    const single = lineTops('<w:spacing w:after="0" w:line="240"/>');
    const oneAndHalf = lineTops('<w:spacing w:after="0" w:line="360"/>');
    const lineSingle = single[1]! - single[0]!;
    expect(oneAndHalf[1]! - oneAndHalf[0]!).toBeCloseTo(lineSingle * 1.5, 6);
    // 14 pt Word line (≈ 5.68 mm) = one handwriting line: space after of
    // one Word line adds one handwriting line between the paragraphs
    const after = lineTops('<w:spacing w:after="322" w:line="240"/>');
    const gap = (tops: number[]) => tops.at(-1)! - tops.at(-2)!;
    expect(gap(after) - gap(single)).toBeCloseTo(lineSingle, 1);
    // contextual spacing: no gap between two paragraphs of the same style
    const contextual = lineTops(
      '<w:contextualSpacing/><w:spacing w:after="322" w:line="240"/>',
    );
    expect(gap(contextual)).toBeCloseTo(gap(single), 6);
  });

  it('writes an equation as one line of text', () => {
    const math = SAMPLE_DOCX.replace(
      '<w:r><w:t>А Б</w:t></w:r>',
      '<w:r><w:t>S = </w:t></w:r><m:oMath><m:f><m:fPr/><m:num><m:r><m:t>a+b</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f><m:r><m:t>+</m:t></m:r><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>',
    );
    const normalized = new DocumentNormalizer().normalize(
      docx(math),
      'a'.repeat(64),
    );
    const first = normalized.sections[0]!.blocks[0]!;
    if (!('runs' in first)) throw new Error('paragraph expected');
    // x² arrives as x + a superscript «2»
    expect(first.runs.map((run) => run.text).join('')).toBe('S = (a+b)/2+x2');
    expect(first.runs.at(-1)).toMatchObject({
      text: '2',
      verticalAlign: 'superscript',
    });
    expect(normalized.warnings).toContainEqual(
      expect.objectContaining({ code: 'EQUATIONS_WRITTEN_AS_TEXT' }),
    );
  });

  it('writes «?» for a character the handwriting has no cell for', () => {
    const unsupported = SAMPLE_DOCX.replace('А Б', 'А 🙂');
    const normalized = new DocumentNormalizer().normalize(
      docx(unsupported),
      'a'.repeat(64),
    );
    const layout = new PageLayoutEngine().layout(
      normalized,
      createPrototypeHandwritingAsset(),
      DEFAULT_COMPILER_CONFIGURATION,
      input(),
      false,
    );
    expect(layout.warnings).toContainEqual(
      expect.objectContaining({
        code: 'MISSING_GLYPHS_REPLACED',
        parameters: expect.objectContaining({ count: 1 }),
      }),
    );
  });

  it('rejects malformed and forward-incompatible asset/configuration data', () => {
    expect(() =>
      parseHandwritingAsset({
        ...createPrototypeHandwritingAsset(),
        unknownField: true,
      }),
    ).toThrow('INVALID_HANDWRITING_ASSET');
    expect(() =>
      parseCompilerConfiguration({
        ...DEFAULT_COMPILER_CONFIGURATION,
        unknownField: true,
      }),
    ).toThrow('INVALID_COMPILER_CONFIGURATION');
  });

  it('reduces idle travel without changing stroke geometry', () => {
    const stroke = (sourceId: string, from: number, to: number): Polyline => ({
      sourceId,
      sourceReference: sourceId,
      category: 'MAIN_TEXT',
      pageNumber: 1,
      dependencyKey: 'block:1',
      toolId: 'tool-main',
      points: [
        { xMm: from, yMm: 0 },
        { xMm: to, yMm: 0 },
      ],
      reversible: true,
      closed: false,
    });
    const groups: StrokeGroup[] = [
      {
        pageNumber: 1,
        dependencyKey: 'block:1',
        toolId: 'tool-main',
        strokes: [stroke('a', 0, 1), stroke('b', 10, 11), stroke('c', 2, 3)],
      },
    ];
    const beforeLength = groups[0]!.strokes.reduce(
      (sum, item) => sum + strokeLength(item),
      0,
    );
    const result = new PathOptimizer().optimize(groups, 100);
    const afterLength = result.groups[0]!.strokes.reduce(
      (sum, item) => sum + strokeLength(item),
      0,
    );
    expect(result.idleAfterMm).toBeLessThan(result.idleBeforeMm);
    expect(afterLength).toBeCloseTo(beforeLength, 10);
    expect(
      result.groups[0]!.strokes.map((item) => item.sourceId).sort(),
    ).toEqual(['a', 'b', 'c']);
  });

  it('escapes tool identifiers in SVG attributes', () => {
    const page = {
      pageNumber: 1,
      sizeMm: { width: 210, height: 297 },
      printableBounds: { minX: 20, minY: 20, maxX: 190, maxY: 277 },
      glyphs: [],
    };
    const groups: StrokeGroup[] = [
      {
        pageNumber: 1,
        dependencyKey: 'block:1',
        toolId: 'tool<unsafe',
        strokes: [
          {
            sourceId: 'source"unsafe',
            sourceReference: 'paragraph:1',
            category: 'MAIN_TEXT',
            pageNumber: 1,
            dependencyKey: 'block:1',
            toolId: 'tool<unsafe',
            points: [
              { xMm: 20, yMm: 20 },
              { xMm: 21, yMm: 21 },
            ],
            reversible: true,
            closed: false,
          },
        ],
      },
    ];
    const svg = new SvgPreviewGenerator().generate(
      page,
      groups,
      DEFAULT_COMPILER_CONFIGURATION,
    );
    expect(svg).toContain('tool&lt;unsafe');
    expect(svg).toContain('source&quot;unsafe');
    expect(svg).not.toContain('tool<unsafe');
  });

  it('preserves randomized finite polylines and never increases idle travel', () => {
    let state = 17;
    const random = () => {
      state = (state * 48_271) % 2_147_483_647;
      return state / 2_147_483_647;
    };
    for (let sample = 0; sample < 50; sample += 1) {
      const strokes: Polyline[] = Array.from(
        { length: 2 + (sample % 12) },
        (_, index) => {
          const x = random() * 100;
          const y = random() * 100;
          return {
            sourceId: `sample:${sample}:stroke:${index}`,
            sourceReference: `sample:${sample}`,
            category: 'MAIN_TEXT',
            pageNumber: 1,
            dependencyKey: 'block:1',
            toolId: 'tool-main',
            points: [
              { xMm: x, yMm: y },
              { xMm: x + random() * 5 + 0.1, yMm: y + random() * 5 + 0.1 },
            ],
            reversible: index % 2 === 0,
            closed: false,
          };
        },
      );
      const beforeIds = strokes.map((stroke) => stroke.sourceId).sort();
      const beforeDraw = strokes.reduce(
        (sum, stroke) => sum + strokeLength(stroke),
        0,
      );
      const result = new PathOptimizer().optimize(
        [
          {
            pageNumber: 1,
            dependencyKey: 'block:1',
            toolId: 'tool-main',
            strokes,
          },
        ],
        10_000,
      );
      const after = result.groups[0]!.strokes;
      expect(result.idleAfterMm).toBeLessThanOrEqual(
        result.idleBeforeMm + 1e-9,
      );
      expect(after.map((stroke) => stroke.sourceId).sort()).toEqual(beforeIds);
      expect(
        after.reduce((sum, stroke) => sum + strokeLength(stroke), 0),
      ).toBeCloseTo(beforeDraw, 9);
    }
  });
});
