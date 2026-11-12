import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { OrdersService } from './orders.service.js';

describe('OrdersService', () => {
  it('checks custom font ownership and an active asset inside the selection query', async () => {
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
      invoice: { findFirst: jest.fn().mockResolvedValue(null) },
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
        assets: { some: { status: 'ACTIVE' } },
        OR: expect.arrayContaining([
          expect.objectContaining({
            type: 'CUSTOM',
            ownerId: 'user-id',
            preparation: { is: { status: 'COMPLETED' } },
          }),
          expect.objectContaining({
            type: 'PRESET',
            systemCode: { in: ['INTER', 'MONTSERRAT'] },
          }),
        ]),
      }),
    });
  });
});
