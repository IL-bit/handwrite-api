import { DocxAnalyzerService } from './docx-analyzer.service.js';
import { InvalidDocxError } from './docx-validator.service.js';

function analyze(body: string) {
  const document = `<?xml version="1.0"?>
    <w:document xmlns:w="w" xmlns:a="a" xmlns:r="r"><w:body>
      <w:p><w:r><w:t>text</w:t></w:r></w:p>
      ${body}
    </w:body></w:document>`;
  return new DocxAnalyzerService().analyze({
    parts: new Map([['word/document.xml', Buffer.from(document)]]),
    entryCount: 3,
    uncompressedBytes: document.length,
  });
}

const A4 = '<w:pgSz w:w="11906" w:h="16838"/>';
const A3 = '<w:pgSz w:w="16838" w:h="23811"/>';
const LETTER = '<w:pgSz w:w="12240" w:h="15840"/>';
const A2 = '<w:pgSz w:w="23811" w:h="33676"/>';

describe('DocxAnalyzerService', () => {
  it('extracts formatting, structure and A3 section facts without text', () => {
    const service = new DocxAnalyzerService();
    const document = `<?xml version="1.0"?>
      <w:document xmlns:w="w" xmlns:a="a" xmlns:r="r"><w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/><w:i/><w:u/><w:color w:val="FF0000"/></w:rPr><w:t>secret text</w:t></w:r></w:p>
        <w:tbl/><w:p><w:r><w:br w:type="page"/><a:blip r:embed="rId1"/></w:r></w:p>
        <w:sectPr><w:pgSz w:w="16838" w:h="23811"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
      </w:body></w:document>`;
    const result = service.analyze({
      parts: new Map([['word/document.xml', Buffer.from(document)]]),
      entryCount: 3,
      uncompressedBytes: document.length,
    });

    expect(result.paperSizes[0]).toEqual(
      expect.objectContaining({ name: 'A3', orientation: 'PORTRAIT' }),
    );
    expect(result.contentSummary).toEqual(
      expect.objectContaining({
        contentCategories: ['MAIN_TEXT', 'HEADINGS', 'EMPHASIS'],
        paragraphs: 2,
        tables: 1,
        embeddedImages: 1,
        explicitPageBreaks: 1,
        headings: 1,
        bold: true,
        italic: true,
        underline: true,
      }),
    );
    expect(JSON.stringify(result)).not.toContain('secret text');
  });

  it('fits a Letter page into A4 with an informational warning', () => {
    const result = analyze(
      `<w:sectPr>${LETTER}<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>`,
    );
    expect(result.paperSizes).toEqual([
      expect.objectContaining({
        name: 'A4',
        widthMm: 210,
        heightMm: 297,
        normalized: true,
        sourceWidthMm: 215.9,
        sourceHeightMm: 279.4,
      }),
    ]);
    expect(result.warnings).toEqual(['PAPER_SIZE_NORMALIZED']);
  });

  it('assumes the default A4 page for a section without w:pgSz', () => {
    const result = analyze('<w:sectPr><w:pgMar w:top="1440"/></w:sectPr>');
    expect(result.paperSizes).toEqual([
      expect.objectContaining({ name: 'A4', defaulted: true }),
    ]);
    expect(result.warnings).toEqual(['PAPER_SIZE_DEFAULTED']);
  });

  it('assumes the default A4 page for an empty w:sectPr and for none', () => {
    expect(analyze('<w:sectPr/>').paperSizes[0]).toEqual(
      expect.objectContaining({ name: 'A4', defaulted: true }),
    );
    expect(analyze('').paperSizes).toEqual([
      expect.objectContaining({ section: 1, name: 'A4', defaulted: true }),
    ]);
  });

  it('accepts a document with A4 and A3 sections', () => {
    const result = analyze(
      `<w:p><w:pPr><w:sectPr>${A4}</w:sectPr></w:pPr></w:p><w:sectPr>${A3}</w:sectPr>`,
    );
    expect(result.paperSizes.map((paper) => paper.name)).toEqual(['A4', 'A3']);
    expect(result.warnings).toEqual([]);
  });

  it('marks a page larger than A3 unsupported with its section and size', () => {
    const result = analyze(
      `<w:p><w:pPr><w:sectPr>${A4}</w:sectPr></w:pPr></w:p><w:sectPr>${A2}</w:sectPr>`,
    );
    expect(result.paperSizes[1]).toEqual(
      expect.objectContaining({
        section: 2,
        name: 'UNSUPPORTED',
        widthMm: 420,
        heightMm: 594,
      }),
    );
    expect(result.warnings).toContain('UNSUPPORTED_PAPER_SIZE');
  });

  it('marks a broken page size unsupported instead of reading it as 0 mm A4', () => {
    const result = analyze(
      '<w:sectPr><w:pgSz w:w="abc" w:h="16838"/></w:sectPr>',
    );
    expect(result.paperSizes[0]?.name).toBe('UNSUPPORTED');
  });

  it('fails a DOCX without word/document.xml with a permanent error code', () => {
    let caught: unknown;
    try {
      new DocxAnalyzerService().analyze({
        parts: new Map(),
        entryCount: 1,
        uncompressedBytes: 0,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidDocxError);
    expect((caught as InvalidDocxError).code).toBe(
      'DOCX_REQUIRED_PART_MISSING',
    );
  });
});
