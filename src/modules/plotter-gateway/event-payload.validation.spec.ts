import { BadRequestException } from '@nestjs/common';
import { validateEventPayload } from './event-payload.validation.js';

describe('validateEventPayload', () => {
  it('accepts the exact event schema', () => {
    expect(() =>
      validateEventPayload('PROGRESS_REPORTED', {
        operationId: 'operation-1',
        acknowledgedLines: 10,
        totalLines: 20,
      }),
    ).not.toThrow();
  });

  it('rejects unknown fields and missing required fields', () => {
    expect(() =>
      validateEventPayload('EXECUTION_COMPLETED', { rawGcode: 'G0 X1 Y1' }),
    ).toThrow(BadRequestException);
    expect(() => validateEventPayload('GRBL_ERROR', {})).toThrow(
      BadRequestException,
    );
  });
});
