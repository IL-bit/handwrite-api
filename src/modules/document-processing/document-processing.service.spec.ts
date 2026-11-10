import { normalizeDocumentFilename } from './document-processing.service.js';

describe('document processing helpers', () => {
  it('removes control characters and limits a displayed filename', () => {
    const normalized = normalizeDocumentFilename(
      `\u0000 report\n${'x'.repeat(300)}.docx`,
    );

    expect(normalized).not.toContain('\u0000');
    expect(normalized).not.toContain('\n');
    expect([...normalized]).toHaveLength(255);
  });

  it('uses a safe fallback for an empty name', () => {
    expect(normalizeDocumentFilename('\u0000\n')).toBe('document.docx');
  });
});
