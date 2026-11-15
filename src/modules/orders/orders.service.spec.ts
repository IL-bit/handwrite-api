import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { OrdersService } from './orders.service.js';

describe('OrdersService', () => {
  it('checks custom font ownership and accepts only ready or submitted profiles', async () => {
    const handwritingFindFirst = jest.fn().mockResolvedValue(null);
    const transaction = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order-id',
          userId: 'user-id',
          status: 'CREATED',
          version: 1,
        }),
      },
      invoice: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn(),
      },
      tariffVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: 'tariff-id' }),
      },
      handwritingProfile: { findFirst: handwritingFindFirst },
      mediaType: { findFirst: jest.fn().mockResolvedValue({ id: 'media-id' }) },
    };
    const service = new OrdersService({
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as never);
    const user = {
      id: 'user-id',
      role: UserRole.CLIENT,
      isBlocked: false,
    } as never;

    await expect(
      service.selectPricingCatalog(
        user,
        'order-id',
        {
          tariffVersionId: 'tariff-id',
          handwritingProfileId: 'foreign-custom-id',
          mediaTypeId: 'media-id',
        },
        'idempotency-key',
      ),
    ).rejects.toThrow('Catalog selection is unavailable');
    expect(handwritingFindFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'foreign-custom-id',
        OR: expect.arrayContaining([
          expect.objectContaining({
            type: 'CUSTOM',
            ownerId: 'user-id',
            OR: expect.arrayContaining([
              expect.objectContaining({
                assets: { some: { status: 'ACTIVE' } },
                preparation: { is: { status: 'COMPLETED' } },
              }),
              expect.objectContaining({
                preparation: {
                  is: expect.objectContaining({
                    sourceFiles: {
                      some: { kind: 'CLIENT_PDF', deletedAt: null },
                    },
                  }),
                },
              }),
            ]),
          }),
          expect.objectContaining({
            type: 'PRESET',
            systemCode: { in: ['INTER', 'MONTSERRAT'] },
          }),
        ]),
      }),
      include: { preparation: { select: { status: true } } },
    });
  });

  it('persists a production hold for an owned pending custom font', async () => {
    const orderUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const transaction = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order-id',
          userId: 'user-id',
          status: 'CONFIGURING',
          version: 1,
          tariffVersionId: null,
          handwritingProfileId: null,
          mediaTypeId: null,
        }),
        updateMany: orderUpdateMany,
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'order-id' }),
      },
      invoice: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn(),
      },
      priceQuote: { updateMany: jest.fn() },
      capacityReservation: { updateMany: jest.fn() },
      capacityReviewRequest: { updateMany: jest.fn() },
      orderEvent: { create: jest.fn() },
      tariffVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: 'tariff-id' }),
      },
      handwritingProfile: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'profile-id',
          type: 'CUSTOM',
          ownerId: 'user-id',
          preparation: { status: 'AWAITING_OPERATOR_TTF' },
        }),
      },
      mediaType: { findFirst: jest.fn().mockResolvedValue({ id: 'media-id' }) },
    };
    const service = new OrdersService({
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as never);

    await service.selectPricingCatalog(
      { id: 'user-id', role: UserRole.CLIENT, isBlocked: false } as never,
      'order-id',
      {
        tariffVersionId: 'tariff-id',
        handwritingProfileId: 'profile-id',
        mediaTypeId: 'media-id',
      },
      'selection-key',
    );

    expect(orderUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          productionHoldReason: 'HANDWRITING_NOT_READY',
          productionHoldAt: expect.any(Date),
        }),
      }),
    );
  });

  it('persists an A4 selection when its published price is explicitly zero', async () => {
    const orderUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const transaction = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order-id',
          userId: 'user-id',
          status: 'CONFIGURING',
          version: 3,
          mediaTypeId: null,
        }),
        updateMany: orderUpdateMany,
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'order-id',
          mediaTypeId: 'a4-id',
        }),
      },
      invoice: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn(),
      },
      mediaType: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'a4-id',
          code: 'A4_SHEETS',
          kind: 'SEPARATE_SHEETS',
          isActive: true,
        }),
      },
      pricingConfigurationVersion: {
        findFirst: jest.fn().mockResolvedValue({
          rules: {
            schemaVersion: 3,
            quoteValidityMinutes: 60,
            tariffPricesByVersion: { tariff: '15' },
            drawingPricePerExtraByTariffVersion: { tariff: '12' },
            mediaPrices: { 'a4-id': '0' },
            urgencyCoefficients: { STANDARD: '1' },
            roundingPolicy: { mode: 'HALF_UP', scale: 2 },
          },
        }),
      },
      priceQuote: { updateMany: jest.fn() },
      capacityReservation: { updateMany: jest.fn() },
      capacityReviewRequest: { updateMany: jest.fn() },
      orderEvent: { create: jest.fn() },
    };
    const service = new OrdersService({
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    } as never);

    await expect(
      service.selectMedia(
        { id: 'user-id', role: UserRole.CLIENT, isBlocked: false } as never,
        'order-id',
        'a4-id',
        'select-a4',
      ),
    ).resolves.toMatchObject({ mediaTypeId: 'a4-id' });
    expect(orderUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ mediaTypeId: 'a4-id' }),
      }),
    );
  });
});
