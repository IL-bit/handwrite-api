import { InvoiceStatus } from '../../generated/prisma/enums.js';
import { assertInvoiceTransition } from './invoice-state.js';

describe('invoice state', () => {
  it.each([
    [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED],
    [InvoiceStatus.DRAFT, InvoiceStatus.CANCELLED],
    [InvoiceStatus.ISSUED, InvoiceStatus.PAID],
    [InvoiceStatus.ISSUED, InvoiceStatus.EXPIRED],
  ])('allows %s -> %s', (current, next) => {
    expect(() => assertInvoiceTransition(current, next)).not.toThrow();
  });

  it('rejects changes from a terminal state', () => {
    expect(() =>
      assertInvoiceTransition(InvoiceStatus.PAID, InvoiceStatus.CANCELLED),
    ).toThrow('Invoice cannot transition');
  });
});
