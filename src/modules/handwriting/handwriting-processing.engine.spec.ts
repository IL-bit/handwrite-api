import { HandwritingProcessingEngine } from './handwriting-processing.engine.js';

describe('HandwritingProcessingEngine', () => {
  it('derives a stable non-sensitive template reference', () => {
    const reference = HandwritingProcessingEngine.reference(
      'cmwabcdefghijklmnop',
    );
    expect(reference).toMatch(/^[A-F0-9]{16}$/u);
    expect(reference).toBe(
      HandwritingProcessingEngine.reference('cmwabcdefghijklmnop'),
    );
    expect(reference).not.toContain('KLMNOP');
  });
});
