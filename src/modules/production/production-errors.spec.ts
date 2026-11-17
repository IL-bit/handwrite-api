import { ConflictException } from '@nestjs/common';
import {
  describeProductionFailure,
  productionErrorCode,
  productionErrorDetail,
} from './production-errors.js';

describe('production failure codes', () => {
  it('keeps the code and the detail of a workspace violation', () => {
    const error = new Error(
      'WORKSPACE_OUT_OF_BOUNDS: point X200 Y-10 is outside the workspace (machine mm)',
    );

    expect(productionErrorCode(error)).toBe('WORKSPACE_OUT_OF_BOUNDS');
    expect(productionErrorDetail(error)).toContain('X200');
    expect(describeProductionFailure('WORKSPACE_OUT_OF_BOUNDS')).toContain(
      'рабочее поле',
    );
  });

  it('explains media placement problems from NC generation', () => {
    const code = productionErrorCode(
      new ConflictException(
        'Media placement does not match page size: page 1 is 210x297 mm',
      ),
    );

    expect(code).toBe('MEDIA_PLACEMENT_DOES_NOT_MATCH_PAGE_SIZE');
    expect(describeProductionFailure(code)).toContain('Размер страницы');
  });

  it('returns null for unknown or missing codes', () => {
    expect(describeProductionFailure('SOMETHING_NEW')).toBeNull();
    expect(describeProductionFailure(null)).toBeNull();
  });
});
