import {
  DOCUMENT_ANALYSIS_INTERNAL_ERROR,
  DOCUMENT_ANALYSIS_TEMPORARY_ERROR,
  classifyAnalysisError,
} from './document-processing.worker.js';
import { InvalidDocxError } from './docx-validator.service.js';
import { DocumentRenderError } from './renderer/libreoffice-document-renderer.js';

describe('classifyAnalysisError', () => {
  it('fails document defects at once with their own code', () => {
    expect(
      classifyAnalysisError(
        new InvalidDocxError('DOCX_REQUIRED_PART_MISSING'),
        'analysis',
      ),
    ).toEqual({ code: 'DOCX_REQUIRED_PART_MISSING', permanent: true });
    expect(
      classifyAnalysisError(
        new DocumentRenderError('RENDERER_FAILED'),
        'analysis',
      ),
    ).toEqual({ code: 'RENDERER_FAILED', permanent: true });
  });

  it('retries renderer timeouts and storage or file system failures', () => {
    expect(
      classifyAnalysisError(
        new DocumentRenderError('RENDERER_TIMEOUT'),
        'analysis',
      ),
    ).toEqual({ code: 'RENDERER_TIMEOUT', permanent: false });
    expect(
      classifyAnalysisError(new Error('socket hang up'), 'download'),
    ).toEqual({ code: DOCUMENT_ANALYSIS_TEMPORARY_ERROR, permanent: false });
    const noSpace = Object.assign(new Error('no space'), { code: 'ENOSPC' });
    expect(classifyAnalysisError(noSpace, 'analysis')).toEqual({
      code: DOCUMENT_ANALYSIS_TEMPORARY_ERROR,
      permanent: false,
    });
  });

  it('does not retry unexpected analysis exceptions as temporary', () => {
    expect(
      classifyAnalysisError(new TypeError('x is undefined'), 'analysis'),
    ).toEqual({ code: DOCUMENT_ANALYSIS_INTERNAL_ERROR, permanent: true });
  });
});
