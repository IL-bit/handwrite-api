import { jest } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { ConflictException } from '@nestjs/common';
import { PaymentMethod, UserRole } from '../../generated/prisma/enums.js';
import { INVOICE_ISSUE_CONFLICT } from './invoice-issue.errors.js';
import { InvoicesService } from './invoices.service.js';

describe('InvoicesService', () => {
  it('copies the zero A4 quote line into the immutable invoice snapshot', async () => {
    const breakdown = {
      lineItems: [
        {
          kind: 'MEDIA',
          ruleCode: 'media:a4-id',
          quantity: '1',
          unitPriceKgs: '0.00',
          amountBeforeKgs: '0.00',
          amountAfterKgs: '0.00',
        },
      ],
      subtotalKgs: '30.00',
      totalKgs: '30.00',
    };
    const invoiceCreate = jest
      .fn()
      .mockImplementation(({ data }) =>
        Promise.resolve({ id: 'invoice', ...data }),
      );
    const transaction = {
      priceQuote: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'quote-id',
          publicId: 'Q-1',
          checksum: 'q'.repeat(64),
          status: 'OFFERED',
          expiresAt: new Date('2026-11-20T00:00:00Z'),
          totalKgs: new Prisma.Decimal('30'),
          orderId: 'order-id',
          orderVersion: 2,
          tariffVersionId: 'tariff-version-id',
          documentAnalysisId: 'analysis-id',
          pricingConfigurationVersionId: 'pricing-id',
          inputs: { mediaTypeId: 'a4-id' },
          breakdown,
          order: {
            id: 'order-id',
            userId: 'user-id',
            status: 'CONFIGURING',
            version: 2,
          },
          invoices: [],
          documentAnalysis: {
            status: 'COMPLETED',
            orderFile: { isCurrent: true },
          },
          pricingConfigurationVersion: { currency: 'KGS', version: 3 },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      capacityReservation: {
        findFirst: jest.fn().mockResolvedValue({ id: 'reservation-id' }),
      },
      invoice: { create: invoiceCreate },
      order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      orderEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const service = new InvoicesService(
      {
        $transaction: jest.fn(
          (callback: (value: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
      } as never,
      {} as never,
      { get: jest.fn().mockReturnValue(900) } as never,
      {} as never,
      null,
    );

    await service.acceptQuote(
      { id: 'user-id', role: UserRole.CLIENT, isBlocked: false } as never,
      'Q-1',
      new Date('2026-11-15T00:00:00Z'),
    );

    expect(invoiceCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amountKgs: new Prisma.Decimal('30'),
          priceSnapshot: expect.objectContaining({
            inputs: { mediaTypeId: 'a4-id' },
            breakdown,
          }),
        }),
      }),
    );
  });

  describe('payment without a completed analysis', () => {
    const user = { id: 'user-id', role: UserRole.CLIENT, isBlocked: false };

    function serviceWith(transaction: Record<string, unknown>) {
      return new InvoicesService(
        {
          $transaction: jest.fn(
            (callback: (value: typeof transaction) => Promise<unknown>) =>
              callback(transaction),
          ),
          ...transaction,
        } as never,
        {} as never,
        { get: jest.fn().mockReturnValue(900) } as never,
        {} as never,
        null,
      );
    }

    it('refuses to accept a quote whose analysis is not COMPLETED', async () => {
      const service = serviceWith({
        priceQuote: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'quote-id',
            status: 'OFFERED',
            expiresAt: new Date('2026-11-20T00:00:00Z'),
            orderVersion: 2,
            order: { userId: 'user-id', status: 'CONFIGURING', version: 2 },
            invoices: [],
            documentAnalysis: {
              status: 'FAILED',
              orderFile: { isCurrent: true },
            },
          }),
        },
      });
      await expect(
        service.acceptQuote(
          user as never,
          'Q-1',
          new Date('2026-11-15T00:00:00Z'),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses to issue payment details for a failed analysis', async () => {
      const draft = {
        id: 'invoice-id',
        publicId: 'INV-1',
        orderId: 'order-id',
        status: 'DRAFT',
        kind: 'INITIAL',
        amountKgs: new Prisma.Decimal('30'),
        paymentMethod: null,
        order: { userId: 'user-id', status: 'AWAITING_PAYMENT' },
      };
      const service = serviceWith({
        invoice: {
          findUnique: jest
            .fn()
            .mockResolvedValueOnce(draft)
            .mockResolvedValueOnce({
              ...draft,
              quote: {
                documentAnalysis: {
                  status: 'FAILED',
                  orderFile: { isCurrent: true },
                },
              },
            }),
        },
        capacityReservation: {
          findFirst: jest.fn().mockResolvedValue({
            expiresAt: new Date('2026-11-16T00:00:00Z'),
          }),
        },
      });
      const issuing = service.issueInvoice(
        user as never,
        'INV-1',
        PaymentMethod.BANK_CARD,
        new Date('2026-11-15T00:00:00Z'),
      );
      await expect(issuing).rejects.toBeInstanceOf(ConflictException);
      await expect(issuing).rejects.toMatchObject({
        code: INVOICE_ISSUE_CONFLICT.DOCUMENT_NOT_ANALYZED,
      });
    });

    it('cancels the unpaid invoice and returns the order to CONFIGURING', async () => {
      const invoiceUpdate = jest.fn().mockResolvedValue({ count: 1 });
      const quoteUpdate = jest.fn().mockResolvedValue({ count: 1 });
      const orderUpdate = jest.fn().mockResolvedValue({ count: 1 });
      const service = serviceWith({
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'order-id',
            userId: 'user-id',
            status: 'AWAITING_PAYMENT',
            version: 4,
            files: [{ analyses: [{ id: 'analysis-2', status: 'FAILED' }] }],
            invoices: [
              {
                id: 'invoice-id',
                quote: { documentAnalysisId: 'analysis-1' },
                paymentAttempts: [],
              },
            ],
          }),
          updateMany: orderUpdate,
        },
        invoice: { updateMany: invoiceUpdate },
        priceQuote: { updateMany: quoteUpdate },
        orderEvent: { create: jest.fn().mockResolvedValue({}) },
      });

      await expect(
        service.ensurePayableDocument(user as never, 'order-id'),
      ).resolves.toBe(false);
      expect(invoiceUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['invoice-id'] } },
          data: expect.objectContaining({ status: 'CANCELLED' }),
        }),
      );
      expect(quoteUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'SUPERSEDED' } }),
      );
      expect(orderUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'CONFIGURING' }),
        }),
      );
    });

    it('keeps a healthy order awaiting payment untouched', async () => {
      const orderUpdate = jest.fn();
      const service = serviceWith({
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'order-id',
            userId: 'user-id',
            status: 'AWAITING_PAYMENT',
            version: 4,
            files: [{ analyses: [{ id: 'analysis-1', status: 'COMPLETED' }] }],
            invoices: [
              {
                id: 'invoice-id',
                quote: { documentAnalysisId: 'analysis-1' },
                paymentAttempts: [],
              },
            ],
          }),
          updateMany: orderUpdate,
        },
      });
      await expect(
        service.ensurePayableDocument(user as never, 'order-id'),
      ).resolves.toBe(true);
      expect(orderUpdate).not.toHaveBeenCalled();
    });
  });
});
