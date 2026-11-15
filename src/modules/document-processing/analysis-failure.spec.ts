import { describeAnalysisFailure } from './analysis-failure.js';

describe('describeAnalysisFailure', () => {
  it('names the unsupported page size and its section', () => {
    const failure = describeAnalysisFailure('UNSUPPORTED_PAPER_SIZE', [
      { section: 1, name: 'A4', widthMm: 210, heightMm: 297 },
      { section: 2, name: 'UNSUPPORTED', widthMm: 420, heightMm: 594 },
    ]);
    expect(failure.reason).toBe(
      'Размер страницы 420×594 мм (раздел 2) не поддерживается.',
    );
    expect(failure.action).toContain('A4 или A3');
    expect(failure.retryable).toBe(false);
  });

  it('explains an unreadable page size', () => {
    expect(
      describeAnalysisFailure('UNSUPPORTED_PAPER_SIZE', [
        { section: 1, name: 'UNSUPPORTED', widthMm: 0, heightMm: 0 },
      ]).reason,
    ).toBe('Не удалось определить размер страницы (раздел 1).');
  });

  it('maps damaged files, renderer failures and temporary errors', () => {
    expect(describeAnalysisFailure('DOCX_INVALID_ZIP').reason).toContain(
      'повреждён',
    );
    expect(describeAnalysisFailure('RENDERER_FAILED').action).toContain(
      'макросы',
    );
    const temporary = describeAnalysisFailure(
      'DOCUMENT_ANALYSIS_TEMPORARY_ERROR',
    );
    expect(temporary.retryable).toBe(true);
    expect(temporary.action).toContain('Повторить анализ');
  });

  it('falls back to a generic text for unknown codes', () => {
    const failure = describeAnalysisFailure('SOMETHING_NEW');
    expect(failure.reason).toBe('Документ не удалось проанализировать.');
    expect(failure.retryable).toBe(false);
  });
});
