import { PNG } from 'pngjs';
import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import { CompilationError } from './compilation-errors.js';
import type { CompilationInput } from './compilation.types.js';
import { DEFAULT_COMPILER_CONFIGURATION } from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { vectorizePicture } from './document/image-vectorizer.js';
import { HandwritingEngine } from './handwriting/handwriting-engine.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';
import {
  PageLayoutEngine,
  PICTURE_MIN_FIT_SCALE,
} from './layout/page-layout.engine.js';
import { MEDIA_PAGE_GEOMETRY } from '../document-processing/paper-size.js';

/** 200 × 100 px white PNG with a black horizontal bar 10 px thick. */
function barPng(): Buffer {
  const png = new PNG({ width: 200, height: 100 });
  for (let y = 0; y < 100; y += 1)
    for (let x = 0; x < 200; x += 1) {
      const ink = y >= 45 && y < 55 && x >= 20 && x < 180;
      const index = (y * 200 + x) * 4;
      png.data[index] =
        png.data[index + 1] =
        png.data[index + 2] =
          ink ? 0 : 255;
      png.data[index + 3] = 255;
    }
  return PNG.sync.write(png);
}

describe('picture vectorizer', () => {
  it('reduces a thick dark bar to one pen line along its middle', () => {
    const lines = vectorizePicture(barPng(), 40, 20, 'paragraph:1:run:1');
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    for (const point of line) expect(point.yMm).toBeCloseTo(10, 0);
    const xs = line.map((point) => point.xMm);
    expect(Math.min(...xs)).toBeLessThan(6);
    expect(Math.max(...xs)).toBeGreaterThan(34);
  });

  it('refuses formats it cannot read', () => {
    expect(() =>
      vectorizePicture(Buffer.from('GIF89a....'), 10, 10, 'p'),
    ).toThrow(new CompilationError('UNSUPPORTED_IMAGE_FORMAT', 'p'));
  });
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function pictureDocx(): ValidatedDocx {
  const drawing = `<w:drawing><wp:inline><wp:extent cx="1440000" cy="720000"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId9"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="${W}">
  <w:body>
    <w:p><w:r><w:t>До</w:t></w:r><w:r>${drawing}</w:r><w:r><w:t>После</w:t></w:r></w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701"/>
    </w:sectPr>
  </w:body>
</w:document>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>`;
  return {
    parts: new Map([
      ['word/document.xml', Buffer.from(xml)],
      ['word/_rels/document.xml.rels', Buffer.from(rels)],
      ['word/media/image1.png', barPng()],
    ]),
    entryCount: 5,
    uncompressedBytes: xml.length,
  };
}

const input = {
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
} satisfies CompilationInput;

describe('pictures in a DOCX', () => {
  it('keeps the picture between the text before and after it', () => {
    const blocks = new DocumentNormalizer().normalize(
      pictureDocx(),
      'a'.repeat(64),
    ).sections[0]!.blocks;
    expect(blocks.map((block) => block.kind)).toEqual([
      'paragraph',
      'picture',
      'paragraph',
    ]);
    const picture = blocks[1]!;
    if (picture.kind !== 'picture') throw new Error('picture expected');
    // 1 440 000 × 720 000 EMU = 40 × 20 mm
    expect([picture.widthMm, picture.heightMm]).toEqual([40, 20]);
    expect(picture.lines).toHaveLength(1);
  });

  it('draws the picture with the main pen under the text before it', () => {
    const asset = createPrototypeHandwritingAsset();
    const layout = new PageLayoutEngine().layout(
      new DocumentNormalizer().normalize(pictureDocx(), 'a'.repeat(64)),
      asset,
      DEFAULT_COMPILER_CONFIGURATION,
      input,
      false,
    );
    const page = layout.pages[0]!;
    expect(page.pictures).toHaveLength(1);
    const picture = page.pictures![0]!;
    expect(picture.toolId).toBe('tool-main');
    expect(picture.category).toBe('DRAWINGS');
    const top = Math.min(...picture.lines.flat().map((point) => point.yMm));
    // «До» — first two glyphs, «После» — the rest
    const before = page.glyphs.slice(0, 2);
    const after = page.glyphs.slice(2);
    expect(top).toBeGreaterThan(
      Math.max(...before.map((glyph) => glyph.baselineYMm)),
    );
    expect(after[0]!.baselineYMm).toBeGreaterThan(top);
    const strokes = new HandwritingEngine()
      .vectorize(layout, asset, 'seed')
      .flatMap((group) => group.strokes)
      .filter((stroke) => stroke.sourceId.startsWith('picture:'));
    expect(strokes).toHaveLength(1);
    expect(strokes[0]!.category).toBe('DRAWINGS');
  });

  it('leaves out a chart or a shape without a picture, keeping the text', () => {
    const docx = pictureDocx();
    const xml = docx.parts
      .get('word/document.xml')!
      .toString('utf8')
      .replace('<a:blip r:embed="rId9"/>', '');
    docx.parts.set('word/document.xml', Buffer.from(xml));
    const normalized = new DocumentNormalizer().normalize(docx, 'a'.repeat(64));
    expect(normalized.sections[0]!.blocks.map((block) => block.kind)).toEqual([
      'paragraph',
    ]);
    expect(normalized.warnings).toContainEqual(
      expect.objectContaining({
        code: 'UNDRAWABLE_OBJECTS_SKIPPED',
        parameters: { count: 1 },
      }),
    );
  });

  it('does not fail on a Word shape with its legacy VML copy (mc:Fallback)', () => {
    // Word saves every shape (line, frame, arrow) twice: DrawingML in
    // mc:Choice and VML w:pict in mc:Fallback. A 35-page DOCX with such a
    // shape used to fail the preview and the compilation (UNSUPPORTED_IMAGE).
    const docx = pictureDocx();
    const shape = `<mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:extent cx="900000" cy="10000"/><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>подпись</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:line/></w:pict></mc:Fallback></mc:AlternateContent>`;
    const xml = docx.parts
      .get('word/document.xml')!
      .toString('utf8')
      .replace('<w:t>До</w:t></w:r>', `<w:t>До</w:t></w:r><w:r>${shape}</w:r>`);
    docx.parts.set('word/document.xml', Buffer.from(xml));
    const normalized = new DocumentNormalizer().normalize(docx, 'a'.repeat(64));
    expect(normalized.sections[0]!.blocks.map((block) => block.kind)).toEqual([
      'paragraph',
      'picture',
      'paragraph',
    ]);
    expect(normalized.warnings).toContainEqual(
      expect.objectContaining({ code: 'UNDRAWABLE_OBJECTS_SKIPPED' }),
    );
  });

  it('draws a picture wrapped in mc:AlternateContent', () => {
    const docx = pictureDocx();
    const xml = docx.parts
      .get('word/document.xml')!
      .toString('utf8')
      .replace(
        /<w:drawing>.*<\/w:drawing>/su,
        (drawing) =>
          `<mc:AlternateContent><mc:Choice Requires="wp14">${drawing}</mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent>`,
      );
    docx.parts.set('word/document.xml', Buffer.from(xml));
    const blocks = new DocumentNormalizer().normalize(docx, 'a'.repeat(64))
      .sections[0]!.blocks;
    expect(blocks.map((block) => block.kind)).toEqual([
      'paragraph',
      'picture',
      'paragraph',
    ]);
  });
});

describe('a picture at the foot of an A5 page', () => {
  /** Ten lines of text (150 mm of the 190 mm page), then a picture `heightMm` tall. */
  const pageWith = (heightMm: number) => {
    const normalized = new DocumentNormalizer().normalize(
      pictureDocx(),
      'a'.repeat(64),
    );
    const [text, picture] = normalized.sections[0]!.blocks;
    if (picture?.kind !== 'picture') throw new Error('picture expected');
    normalized.sections[0]!.blocks = [
      ...Array.from({ length: 10 }, () => text!),
      { ...picture, widthMm: heightMm * 2, heightMm },
    ];
    return new PageLayoutEngine().layout(
      normalized,
      createPrototypeHandwritingAsset(),
      DEFAULT_COMPILER_CONFIGURATION,
      { ...input, pageGeometry: { ...MEDIA_PAGE_GEOMETRY.A5! } },
      false,
    ).pages;
  };
  const bottom = (lines: { yMm: number }[][]) =>
    Math.max(...lines.flat().map((point) => point.yMm));

  it('shrinks a picture a little too tall to fit the rest of the page', () => {
    const pages = pageWith(50);
    expect(pages).toHaveLength(1);
    const picture = pages[0]!.pictures![0]!;
    expect(bottom(picture.lines)).toBeLessThanOrEqual(190 + 1e-6);
  });

  it('moves a picture far too tall for the rest of the page to the next', () => {
    const room = 190 - 150;
    const pages = pageWith((room / PICTURE_MIN_FIT_SCALE) * 1.5);
    expect(pages).toHaveLength(2);
    expect(pages[0]!.pictures ?? []).toHaveLength(0);
    expect(pages[1]!.pictures).toHaveLength(1);
  });
});
