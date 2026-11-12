import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { CatalogAdminService } from './catalog-admin.service.js';

describe('CatalogAdminService', () => {
  it('reschedules only an unused future version and updates the previous boundary', async () => {
    const currentValidFrom = new Date(Date.now() + 2 * 24 * 60 * 60_000);
    const nextValidFrom = new Date(Date.now() + 3 * 24 * 60 * 60_000);
    const previous = {
      id: 'previous-id',
      tariffId: 'tariff-id',
      version: 1,
      validFrom: new Date(Date.now() - 24 * 60 * 60_000),
    };
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const update = jest.fn().mockResolvedValue({});
    const auditCreate = jest.fn().mockResolvedValue({});
    const transaction = {
      tariffVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'version-id',
          tariffId: 'tariff-id',
          version: 2,
          validFrom: currentValidFrom,
          tariff: { id: 'tariff-id' },
        }),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(previous),
        updateMany,
        update,
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'version-id' }),
      },
      order: { count: jest.fn().mockResolvedValue(0) },
      priceQuote: { count: jest.fn().mockResolvedValue(0) },
      pricingConfigurationVersion: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      adminAuditEvent: { create: auditCreate },
    };
    const prisma = {
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const service = new CatalogAdminService(prisma as never);

    await service.rescheduleFutureTariffVersion(
      {
        id: 'admin-id',
        role: UserRole.ADMIN,
        isBlocked: false,
      } as never,
      'version-id',
      nextValidFrom,
    );

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'version-id', validFrom: currentValidFrom },
      data: { validFrom: nextValidFrom },
    });
    expect(update).toHaveBeenCalledWith({
      where: { id: 'previous-id' },
      data: { validTo: nextValidFrom },
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'TARIFF_VERSION_RESCHEDULED' }),
    });
  });
});
