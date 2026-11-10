import { ConflictException } from '@nestjs/common';
import { PaymentAttemptStatus } from '../../generated/prisma/enums.js';

const ALLOWED_TRANSITIONS: Readonly<
  Record<PaymentAttemptStatus, PaymentAttemptStatus[]>
> = {
  [PaymentAttemptStatus.SUBMITTED]: [PaymentAttemptStatus.UNDER_REVIEW],
  [PaymentAttemptStatus.UNDER_REVIEW]: [
    PaymentAttemptStatus.CONFIRMED,
    PaymentAttemptStatus.REJECTED,
  ],
  [PaymentAttemptStatus.CONFIRMED]: [],
  [PaymentAttemptStatus.REJECTED]: [],
};

export function assertPaymentTransition(
  current: PaymentAttemptStatus,
  next: PaymentAttemptStatus,
): void {
  if (current === next) return;
  if (!ALLOWED_TRANSITIONS[current].includes(next)) {
    throw new ConflictException(`Payment cannot transition to ${next}`);
  }
}

export function normalizeTronTransactionHash(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) {
    throw new ConflictException('Transaction hash has an invalid format');
  }
  return normalized;
}
