import { jest } from '@jest/globals';
import {
  ContentCategory,
  ToolType,
  UserRole,
} from '../../generated/prisma/enums.js';
import {
  CatalogPricingAdminService,
  SUPPORTED_TOOL_PRICING_CATEGORIES,
} from './catalog-pricing-admin.service.js';

const actor = {
  id: 'admin-id',
  role: UserRole.ADMIN,
  isBlocked: false,
} as never;

const tool = {
  id: 'tool-id',
  code: 'BLUE_PEN',
  displayName: 'Синяя ручка',
  type: ToolType.PEN,
  color: 'Синий',
  variant: null,
  isActive: true,
};

function toolInput() {
  return {
    code: 'BLUE_PEN',
    displayName: 'Синяя ручка',
    type: ToolType.PEN,
    color: 'Синий',
    operationId: 'tg:1:catalog:tool',
    charges: Object.fromEntries(
      Object.values(ContentCategory).map((category) => [category, '0']),
    ) as Record<ContentCategory, string>,
  };
}

function service(
  prisma: Record<string, unknown>,
  pricing: Record<string, unknown> = {},
  query: Record<string, unknown> = {},
) {
  return new CatalogPricingAdminService(
    prisma as never,
    pricing as never,
    query as never,
  );
}

describe('CatalogPricingAdminService', () => {
  it('covers every generated tool category', () => {
    expect(new Set(SUPPORTED_TOOL_PRICING_CATEGORIES)).toEqual(
      new Set(Object.values(ContentCategory)),
    );
  });

  it.each(['-1', 'NaN', '1e3', '1 000', '1000000.01'])(
    'rejects invalid surcharge %s before opening a transaction',
    async (price) => {
      const transaction = jest.fn();
      const input = toolInput();
      input.charges.MAIN_TEXT = price;

      await expect(
        service({ $transaction: transaction }).createTool(actor, input),
      ).rejects.toThrow(/Доплата/u);
      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it('creates, activates and publishes a tool atomically with five prices', async () => {
    const rules = {
      schemaVersion: 3,
      quoteValidityMinutes: 60,
      tariffPricesByVersion: { tariff: '15' },
      drawingPricePerExtraByTariffVersion: { tariff: '12' },
      urgencyCoefficients: { STANDARD: '1' },
      roundingPolicy: { mode: 'HALF_UP', scale: 2 },
    };
    const pricingFind = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'published-id',
        version: 1,
        rules,
        checksum: 'a'.repeat(64),
      });
    const updatePublished = jest.fn().mockResolvedValue({
      id: 'draft-id',
      version: 2,
      status: 'PUBLISHED',
    });
    const transaction = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      systemMetadata: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
      },
      tool: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(tool),
        update: jest.fn(),
      },
      pricingConfigurationVersion: {
        findFirst: pricingFind,
        aggregate: jest.fn().mockResolvedValue({ _max: { version: 1 } }),
        create: jest
          .fn()
          .mockImplementation(({ data }) =>
            Promise.resolve({ id: 'draft-id', ...data }),
          ),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: updatePublished,
      },
      adminAuditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const validateCatalogReferences = jest.fn().mockResolvedValue(undefined);
    const catalog = service(
      {
        $transaction: jest.fn(
          (callback: (client: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
      },
      { validateCatalogReferences },
      { listPricedTools: jest.fn().mockResolvedValue([tool]) },
    );

    await expect(catalog.createTool(actor, toolInput())).resolves.toMatchObject(
      {
        state: 'CREATED_ACTIVE_AND_PUBLISHED',
        item: tool,
        publishedVersion: 2,
      },
    );
    expect(validateCatalogReferences).toHaveBeenCalledTimes(1);
    const publishedRules = updatePublished.mock.calls[0]?.[0]?.data?.rules as {
      toolChargesByToolAndCategory: Record<string, string>;
    };
    expect(
      Object.keys(publishedRules.toolChargesByToolAndCategory),
    ).toHaveLength(5);
    expect(transaction.systemMetadata.create).toHaveBeenCalledTimes(1);
  });

  it('does not hide publication errors behind a partial-success state', async () => {
    const transaction = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      systemMetadata: { findUnique: jest.fn().mockResolvedValue(null) },
      tool: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(tool),
      },
      pricingConfigurationVersion: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const catalog = service({
      $transaction: jest.fn(
        (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    });

    await expect(catalog.createTool(actor, toolInput())).rejects.toThrow(
      'PUBLISHED_PRICING_REQUIRED',
    );
  });
});
