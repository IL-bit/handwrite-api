import { HandwritingPreparationStatus as S } from '../../generated/prisma/enums.js';
import {
  assertHandwritingPreparationTransition,
  canTransitionHandwritingPreparation,
  isHandwritingOrderable,
} from './handwriting-preparation-state.js';

describe('handwriting preparation state', () => {
  it.each([
    [S.AWAITING_UPLOAD, S.PRECHECKING],
    [S.AWAITING_UPLOAD, S.AWAITING_PAYMENT],
    [S.PRECHECKING, S.AWAITING_PAYMENT],
    [S.PRECHECKING, S.PENDING],
    [S.PRECHECKING, S.NEEDS_SAMPLES],
    [S.AWAITING_PAYMENT, S.PENDING],
    [S.AWAITING_PAYMENT, S.PRECHECKING],
    [S.PENDING, S.PROCESSING],
    [S.PENDING, S.AWAITING_PAYMENT],
    [S.PROCESSING, S.AWAITING_CONFIRMATION],
    [S.PROCESSING, S.NEEDS_SAMPLES],
    [S.PROCESSING, S.FAILED],
    [S.NEEDS_SAMPLES, S.PRECHECKING],
    [S.AWAITING_CONFIRMATION, S.COMPLETED],
    [S.AWAITING_CONFIRMATION, S.PRECHECKING],
    [S.FAILED, S.PRECHECKING],
    [S.AWAITING_OPERATOR_TTF, S.AWAITING_OPERATOR_REVIEW],
    [S.AWAITING_OPERATOR_REVIEW, S.COMPLETED],
  ])('allows %s → %s', (from, to) => {
    expect(canTransitionHandwritingPreparation(from, to)).toBe(true);
    expect(() =>
      assertHandwritingPreparationTransition(from, to),
    ).not.toThrow();
  });

  it.each([
    // Generation is reachable only through a confirmed payment (PENDING).
    [S.AWAITING_PAYMENT, S.PROCESSING],
    [S.AWAITING_PAYMENT, S.AWAITING_CONFIRMATION],
    [S.AWAITING_UPLOAD, S.PENDING],
    [S.AWAITING_UPLOAD, S.PROCESSING],
    [S.PRECHECKING, S.PROCESSING],
    [S.PRECHECKING, S.AWAITING_CONFIRMATION],
    [S.NEEDS_SAMPLES, S.PROCESSING],
    [S.AWAITING_UPLOAD, S.COMPLETED],
    [S.PENDING, S.COMPLETED],
    [S.COMPLETED, S.PENDING],
    [S.COMPLETED, S.PRECHECKING],
    [S.CANCELLED, S.AWAITING_UPLOAD],
  ])('forbids %s → %s', (from, to) => {
    expect(canTransitionHandwritingPreparation(from, to)).toBe(false);
    expect(() => assertHandwritingPreparationTransition(from, to)).toThrow(
      `Handwriting preparation cannot transition from ${from} to ${to}`,
    );
  });

  it('defines a transition row for every status', () => {
    for (const status of Object.values(S)) {
      expect(canTransitionHandwritingPreparation(status, status)).toBe(true);
    }
  });

  it('allows ordering an unpaid font only once the template is accepted', () => {
    expect(
      isHandwritingOrderable({ status: S.AWAITING_PAYMENT, paidAt: null }),
    ).toBe(true);
    for (const status of [
      S.AWAITING_UPLOAD,
      S.PRECHECKING,
      S.PENDING,
      S.PROCESSING,
      S.NEEDS_SAMPLES,
      S.AWAITING_CONFIRMATION,
    ]) {
      expect(isHandwritingOrderable({ status, paidAt: null })).toBe(false);
    }
  });

  it('allows ordering a paid font while it is being generated', () => {
    const paidAt = new Date();
    for (const status of [
      S.PENDING,
      S.PROCESSING,
      S.NEEDS_SAMPLES,
      S.AWAITING_CONFIRMATION,
    ]) {
      expect(isHandwritingOrderable({ status, paidAt })).toBe(true);
    }
    expect(isHandwritingOrderable({ status: S.AWAITING_UPLOAD, paidAt })).toBe(
      false,
    );
  });
});
