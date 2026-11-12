import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { PricingConfigurationService } from './pricing-configuration.service.js';

describe('PricingConfigurationService', () => {
  it('updates a media rule optimistically and writes an audit event', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const auditCreate = jest.fn().mockResolvedValue({});
    const transaction = {
      pricingConfigurationVersion: { updateMany },
      adminAuditEvent: { create: auditCreate },
    };
    const prisma = {
      mediaType: { count: jest.fn().mockResolvedValue(1) },
      pricingConfigurationVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'draft-id',
          status: 'DRAFT',
          checksum: 'old-checksum',
          rules: { schemaVersion: 1, mediaPrices: {} },
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'draft-id' }),
      },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const service = new PricingConfigurationService(prisma as never);
    const actor = {
      id: 'admin-id',
      role: UserRole.ADMIN,
      isBlocked: false,
    };

    await service.setMediaPrice(actor as never, 'draft-id', 'media-id', '0');

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ checksum: 'old-checksum' }),
        data: expect.objectContaining({
          rules: { schemaVersion: 1, mediaPrices: { 'media-id': '0' } },
        }),
      }),
    );
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'PRICING_MEDIA_RULE_CHANGED',
        entityId: 'draft-id',
        metadata: { rule: 'media-id', operation: 'set' },
      }),
    });
  });
});
