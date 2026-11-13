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

  it.each([
    {
      name: 'an active asset is missing',
      profiles: [{ id: 'inter-id', systemCode: 'INTER' }],
      coefficients: { 'inter-id': '1', 'montserrat-id': '1' },
      message: 'System handwriting profiles are incomplete',
    },
    {
      name: 'an explicit coefficient is missing',
      profiles: [
        { id: 'inter-id', systemCode: 'INTER' },
        { id: 'montserrat-id', systemCode: 'MONTSERRAT' },
      ],
      coefficients: { 'inter-id': '1' },
      message: 'System handwriting pricing rule is missing',
    },
  ])(
    'blocks publishing when $name',
    async ({ profiles, coefficients, message }) => {
      const prisma = {
        pricingConfigurationVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'draft-id',
            status: 'DRAFT',
            rules: {
              schemaVersion: 1,
              quoteValidityMinutes: 60,
              tariffPricesByVersion: { 'tariff-version-id': '10' },
              handwritingCoefficients: coefficients,
              roundingPolicy: { mode: 'HALF_UP', scale: 2 },
            },
          }),
        },
        tariffVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'tariff-version-id',
              pricePerPageKgs: { equals: () => true },
              tariff: { isActive: true },
            },
          ]),
        },
        tool: { count: jest.fn().mockResolvedValue(0) },
        mediaType: { count: jest.fn().mockResolvedValue(0) },
        handwritingProfile: {
          count: jest.fn().mockResolvedValue(Object.keys(coefficients).length),
          findMany: jest.fn().mockResolvedValue(profiles),
        },
      };
      const service = new PricingConfigurationService(prisma as never);

      await expect(service.validateDraft('draft-id')).rejects.toThrow(message);
    },
  );

  it('blocks publishing an incomplete drawing matrix', async () => {
    const prisma = {
      pricingConfigurationVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'draft-id',
          status: 'DRAFT',
          rules: {
            schemaVersion: 1,
            quoteValidityMinutes: 60,
            tariffPricesByVersion: { 'tariff-version-id': '10' },
            drawingPricesByTypeAndComplexity: { 'SKETCH:SIMPLE': '10' },
            roundingPolicy: { mode: 'HALF_UP', scale: 2 },
          },
        }),
      },
      tariffVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'tariff-version-id',
            pricePerPageKgs: { equals: () => true },
            tariff: { isActive: true },
          },
        ]),
      },
    };
    const service = new PricingConfigurationService(prisma as never);

    await expect(service.validateDraft('draft-id')).rejects.toThrow(
      'Drawing pricing matrix is incomplete',
    );
  });
});
