import { ConflictException } from '@nestjs/common';
import { HandwritingPreparationStatus as S } from '../../generated/prisma/enums.js';

/**
 * Custom handwriting preparation lifecycle.
 *
 * AWAITING_UPLOAD → PRECHECKING → AWAITING_PAYMENT → PENDING → PROCESSING
 *   → AWAITING_CONFIRMATION → COMPLETED
 *
 * Generation (PENDING / PROCESSING) is reachable only through a confirmed
 * setup payment (`paidAt`); the worker additionally refuses unpaid jobs.
 * docs/development/tz-custom-handwriting-template-and-payment-gate.md
 */
const ALLOWED_TRANSITIONS: Readonly<Record<S, readonly S[]>> = {
  [S.AWAITING_UPLOAD]: [
    S.PRECHECKING,
    // Engine disabled: the precheck is skipped (fail-open for precheck only).
    S.AWAITING_PAYMENT,
    // Legacy operator flow.
    S.AWAITING_OPERATOR_TTF,
    S.CANCELLED,
  ],
  [S.PRECHECKING]: [
    S.AWAITING_PAYMENT,
    // Precheck passed and the setup is already paid (free re-upload).
    S.PENDING,
    S.NEEDS_SAMPLES,
    S.FAILED,
    S.CANCELLED,
  ],
  [S.AWAITING_PAYMENT]: [
    // Setup payment confirmed.
    S.PENDING,
    // Client replaced the PDF before paying.
    S.PRECHECKING,
    S.CANCELLED,
  ],
  [S.PENDING]: [
    S.PROCESSING,
    // Setup payment revoked.
    S.AWAITING_PAYMENT,
    S.FAILED,
    S.CANCELLED,
  ],
  [S.PROCESSING]: [
    S.AWAITING_CONFIRMATION,
    S.NEEDS_SAMPLES,
    // Transient worker failure, retried later.
    S.PENDING,
    S.FAILED,
    S.AWAITING_PAYMENT,
    S.CANCELLED,
  ],
  [S.NEEDS_SAMPLES]: [
    S.PRECHECKING,
    S.AWAITING_PAYMENT,
    S.PENDING,
    S.FAILED,
    S.CANCELLED,
  ],
  [S.AWAITING_CONFIRMATION]: [
    S.COMPLETED,
    // Client re-uploads instead of confirming.
    S.PRECHECKING,
    S.AWAITING_PAYMENT,
    S.PENDING,
    S.CANCELLED,
  ],
  [S.FAILED]: [
    S.PRECHECKING,
    S.AWAITING_PAYMENT,
    S.PENDING,
    S.AWAITING_OPERATOR_TTF,
    S.CANCELLED,
  ],
  [S.AWAITING_OPERATOR_TTF]: [S.AWAITING_OPERATOR_REVIEW, S.CANCELLED],
  [S.AWAITING_OPERATOR_REVIEW]: [
    S.AWAITING_OPERATOR_REVIEW,
    S.COMPLETED,
    S.CANCELLED,
  ],
  [S.COMPLETED]: [],
  [S.CANCELLED]: [],
};

/** Statuses from which the client may upload (or replace) the filled PDF. */
export const HANDWRITING_UPLOAD_STATUSES: readonly S[] = [
  S.AWAITING_UPLOAD,
  S.AWAITING_PAYMENT,
  S.AWAITING_CONFIRMATION,
  S.NEEDS_SAMPLES,
  S.FAILED,
];

/**
 * Statuses in which an order with this (not yet ready) handwriting can be
 * priced. AWAITING_PAYMENT is the regular case (the setup line is charged);
 * the rest require `paidAt` (setup already paid by another invoice).
 */
export const HANDWRITING_ORDERABLE_UNPAID_STATUSES: readonly S[] = [
  S.AWAITING_PAYMENT,
  S.AWAITING_OPERATOR_TTF,
  S.AWAITING_OPERATOR_REVIEW,
];
export const HANDWRITING_ORDERABLE_PAID_STATUSES: readonly S[] = [
  S.AWAITING_PAYMENT,
  S.PRECHECKING,
  S.PENDING,
  S.PROCESSING,
  S.NEEDS_SAMPLES,
  S.AWAITING_CONFIRMATION,
  S.AWAITING_OPERATOR_TTF,
  S.AWAITING_OPERATOR_REVIEW,
];

export function canTransitionHandwritingPreparation(
  current: S,
  next: S,
): boolean {
  return current === next || ALLOWED_TRANSITIONS[current].includes(next);
}

export function assertHandwritingPreparationTransition(
  current: S,
  next: S,
): void {
  if (!canTransitionHandwritingPreparation(current, next)) {
    throw new ConflictException(
      `Handwriting preparation cannot transition from ${current} to ${next}`,
    );
  }
}

export function isHandwritingOrderable(preparation: {
  status: S;
  paidAt: Date | null;
}): boolean {
  return (
    preparation.paidAt === null
      ? HANDWRITING_ORDERABLE_UNPAID_STATUSES
      : HANDWRITING_ORDERABLE_PAID_STATUSES
  ).includes(preparation.status);
}
