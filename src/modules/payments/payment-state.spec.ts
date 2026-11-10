import { PaymentAttemptStatus } from '../../generated/prisma/enums.js';
import {
  assertPaymentTransition,
  normalizeTronTransactionHash,
} from './payment-state.js';

describe('payment state', () => {
  it('normalizes a TRON transaction hash', () => {
    expect(normalizeTronTransactionHash('A'.repeat(64))).toBe('a'.repeat(64));
  });

  it('rejects explorer URLs and malformed hashes', () => {
    expect(() =>
      normalizeTronTransactionHash('https://tronscan.org/#/transaction/abc'),
    ).toThrow('invalid format');
  });

  it('keeps confirmed attempts terminal', () => {
    expect(() =>
      assertPaymentTransition(
        PaymentAttemptStatus.CONFIRMED,
        PaymentAttemptStatus.REJECTED,
      ),
    ).toThrow('Payment cannot transition');
  });
});
