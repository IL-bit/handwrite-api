import { ConflictException } from '@nestjs/common';
import { InvoiceStatus } from '../../generated/prisma/enums.js';

const ALLOWED_TRANSITIONS: Readonly<Record<InvoiceStatus, InvoiceStatus[]>> = {
  [InvoiceStatus.DRAFT]: [InvoiceStatus.ISSUED, InvoiceStatus.CANCELLED],
  [InvoiceStatus.ISSUED]: [
    InvoiceStatus.PAID,
    InvoiceStatus.EXPIRED,
    InvoiceStatus.CANCELLED,
  ],
  [InvoiceStatus.PAID]: [],
  [InvoiceStatus.EXPIRED]: [],
  [InvoiceStatus.CANCELLED]: [],
};

export function assertInvoiceTransition(
  current: InvoiceStatus,
  next: InvoiceStatus,
): void {
  if (current === next) return;
  if (!ALLOWED_TRANSITIONS[current].includes(next)) {
    throw new ConflictException(`Invoice cannot transition to ${next}`);
  }
}
