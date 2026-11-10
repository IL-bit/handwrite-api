import { LibreOfficeDocumentRenderer } from './libreoffice-document-renderer.js';
import type { DocumentRenderError } from './libreoffice-document-renderer.js';

describe('LibreOfficeDocumentRenderer', () => {
  it('returns a stable failure when the renderer is unavailable', async () => {
    const renderer = new LibreOfficeDocumentRenderer({
      get: (name: string) =>
        name === 'LIBREOFFICE_PATH'
          ? 'definitely-missing-libreoffice-binary'
          : 1_000,
    } as never);

    await expect(renderer.render('document.docx')).rejects.toEqual(
      expect.objectContaining<Partial<DocumentRenderError>>({
        code: 'RENDERER_UNAVAILABLE',
      }),
    );
  });
});
