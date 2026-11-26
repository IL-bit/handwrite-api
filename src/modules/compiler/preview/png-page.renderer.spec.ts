import { writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import type { ValidatedDocx } from '../../document-processing/docx-validator.service.js';
import { MEDIA_PAGE_GEOMETRY } from '../../document-processing/paper-size.js';
import type { CompilationInput } from '../compilation.types.js';
import { DEFAULT_COMPILER_CONFIGURATION } from '../compiler-configuration.js';
import { DocumentNormalizer } from '../document/document-normalizer.js';
import { HandwritingEngine } from '../handwriting/handwriting-engine.js';
import { loadSystemHandwritingAsset } from '../handwriting/system-handwriting-assets.js';
import { PageLayoutEngine } from '../layout/page-layout.engine.js';
import { renderPagePng } from './png-page.renderer.js';

const TEXT =
  'Лекция 1. Введение в предмет. Конспект пишется плоттером настоящей ручкой, как от руки.';

function docx(paragraphs: number): ValidatedDocx {
  const body = Array.from(
    { length: paragraphs },
    () => `<w:p><w:r><w:t>${TEXT}</w:t></w:r></w:p>`,
  ).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`;
  return {
    parts: new Map([['word/document.xml', Buffer.from(xml)]]),
    entryCount: 3,
    uncompressedBytes: Buffer.byteLength(xml),
  };
}

function input(a5: boolean): CompilationInput {
  const tools = {
    MAIN_TEXT: 'preview',
    HEADINGS: 'preview',
    LABELS: 'preview',
    EMPHASIS: 'preview',
    DRAWINGS: 'preview',
  };
  const geometry = MEDIA_PAGE_GEOMETRY.A5;
  return {
    schemaVersion: 1,
    compilationId: 'preview-order-1',
    orderId: 'order-1',
    orderVersion: 1,
    sourceFileId: 'source-1',
    sourceSha256: 'a'.repeat(64),
    documentAnalysisId: 'analysis-1',
    documentAnalysisVersion: 1,
    parserVersion: 'docx-normalizer-v1',
    renderer: { name: 'test', version: '1' },
    pageCount: 35,
    paperSizes: [],
    contentCategories: ['MAIN_TEXT'],
    handwritingProfileId: 'profile-1',
    handwritingAsset: { id: 'asset-1', version: 1, sha256: 'b'.repeat(64) },
    toolsByCategory: tools,
    density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
    compilerConfiguration: { id: 'c', version: 1, checksum: 'c'.repeat(64) },
    ...(a5 && geometry !== null
      ? { pageGeometry: { ...geometry, grid: { ...geometry.grid! } } }
      : {}),
    createdAt: '1970-01-01T00:00:00.000Z',
  };
}

function render(a5: boolean) {
  const { asset } = loadSystemHandwritingAsset('INTER');
  const layout = new PageLayoutEngine().layout(
    new DocumentNormalizer().normalize(docx(200), 'a'.repeat(64)),
    asset,
    DEFAULT_COMPILER_CONFIGURATION,
    input(a5),
    true,
  );
  const first = layout.pages[0]!;
  const groups = new HandwritingEngine().vectorize(
    { ...layout, pages: [first] },
    asset,
    'preview-seed',
  );
  const png = renderPagePng(first, groups, {
    // small in tests: pngjs encoding is slow under jest's VM (fast in node)
    pxPerMm: 2,
    penWidthMm: 0.45,
    ...(a5 ? { gridCellMm: 5 } : {}),
  });
  return { png, pages: layout.pages.length, first };
}

describe('renderPagePng', () => {
  it.each([
    ['A4 sheet', false],
    ['A5 notebook grid', true],
  ])(
    'draws the first page of a long document in blue ink (%s)',
    (_name, a5) => {
      const { png, pages, first } = render(a5);
      expect(pages).toBeGreaterThan(1);
      const image = PNG.sync.read(png);
      expect(image.width).toBe(Math.round(first.sizeMm.width * 2));
      let ink = 0;
      for (let index = 0; index < image.data.length; index += 4) {
        const [r, g, b] = [
          image.data[index]!,
          image.data[index + 1]!,
          image.data[index + 2]!,
        ];
        if (b > 100 && r < 90 && g < 110) ink += 1;
      }
      // a full page of handwriting, not a blank sheet
      expect(ink / (image.width * image.height)).toBeGreaterThan(0.01);
      expect(png.length).toBeLessThan(5 * 1024 * 1024);
      const out = process.env.PREVIEW_OUT;
      if (out !== undefined) {
        writeFileSync(`${out}/preview-${a5 ? 'a5' : 'a4'}.png`, png);
      }
    },
  );
});
