import { ConflictException } from '@nestjs/common';

/**
 * Stable machine codes of the conflicts `InvoicesService.issueInvoice()` can
 * raise. The bot maps each one to a concrete screen and a way to recover;
 * the human-readable messages stay unchanged for logs and older callers.
 */
export const INVOICE_ISSUE_CONFLICT = {
  RESERVATION_EXPIRED: 'INVOICE_RESERVATION_EXPIRED',
  NOT_DRAFT: 'INVOICE_NOT_DRAFT',
  ORDER_NOT_PAYABLE: 'ORDER_NOT_PAYABLE',
  OBLIGATION_ACTIVE: 'INVOICE_OBLIGATION_ACTIVE',
  VERSION_CONFLICT: 'INVOICE_VERSION_CONFLICT',
  AMOUNT_INVALID: 'INVOICE_AMOUNT_INVALID',
  METHOD_NOT_SUPPORTED: 'INVOICE_METHOD_NOT_SUPPORTED',
  DOCUMENT_NOT_ANALYZED: 'INVOICE_DOCUMENT_NOT_ANALYZED',
} as const;

export type InvoiceIssueConflictCode =
  (typeof INVOICE_ISSUE_CONFLICT)[keyof typeof INVOICE_ISSUE_CONFLICT];

export const INVOICE_ISSUE_CONFLICT_MESSAGES: Record<
  InvoiceIssueConflictCode,
  string
> = {
  INVOICE_RESERVATION_EXPIRED: 'Capacity reservation is stale or expired',
  INVOICE_NOT_DRAFT: 'Invoice cannot be issued',
  ORDER_NOT_PAYABLE: 'Order is not payable',
  INVOICE_OBLIGATION_ACTIVE: 'Invoice obligation is already active',
  INVOICE_VERSION_CONFLICT: 'Invoice was already changed',
  INVOICE_AMOUNT_INVALID: 'Invoice amount must be positive',
  INVOICE_METHOD_NOT_SUPPORTED: 'Payment method is not supported',
  INVOICE_DOCUMENT_NOT_ANALYZED:
    'The current document has no completed analysis',
};

export class InvoiceIssueConflictException extends ConflictException {
  constructor(readonly code: InvoiceIssueConflictCode) {
    super(INVOICE_ISSUE_CONFLICT_MESSAGES[code]);
  }
}

export function invoiceIssueConflictCode(
  error: unknown,
): InvoiceIssueConflictCode | null {
  return error instanceof InvoiceIssueConflictException ? error.code : null;
}
