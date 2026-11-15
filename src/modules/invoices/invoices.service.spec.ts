import { jest } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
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
          documentAnalysis: { orderFile: { isCurrent: true } },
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
});
