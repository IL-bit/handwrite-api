import { DocxAnalyzerService } from './docx-analyzer.service.js';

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
});
