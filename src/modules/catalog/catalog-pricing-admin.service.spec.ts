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
            Promise.resolve({ id: 'published-v2', ...data }),
          ),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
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
    const createCall = transaction.pricingConfigurationVersion.create.mock
      .calls[0]?.[0] as {
      data: {
        status: string;
        rules: { toolChargesByToolAndCategory: Record<string, string> };
      };
    };
    expect(createCall.data.status).toBe('PUBLISHED');
    const publishedRules = createCall.data.rules;
    expect(
      transaction.pricingConfigurationVersion.update,
    ).not.toHaveBeenCalled();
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

  it('does not publish unrelated draft changes from the creation wizard', async () => {
    const transaction = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      systemMetadata: { findUnique: jest.fn().mockResolvedValue(null) },
      tool: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(tool),
      },
      pricingConfigurationVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'unrelated-draft',
          status: 'DRAFT',
          rules: {},
        }),
      },
    };
    const catalog = service({
      $transaction: jest.fn(
        (callback: (client: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    });

    await expect(catalog.createTool(actor, toolInput())).rejects.toThrow(
      'CATALOG_UNRELATED_DRAFT_REQUIRED',
    );
  });

  it('adds a new position to the existing draft without publishing it', async () => {
    const draftRules = {
      schemaVersion: 3,
      quoteValidityMinutes: 60,
      tariffPricesByVersion: { tariff: '20' },
      drawingPricePerExtraByTariffVersion: { tariff: '12' },
      urgencyCoefficients: { STANDARD: '1' },
      roundingPolicy: { mode: 'HALF_UP', scale: 2 },
      mediaPrices: {},
    };
    const media = {
      id: 'media-id',
      code: 'A3_SHEETS',
      displayName: 'Листы A3',
      kind: 'SEPARATE_SHEETS',
      requiresMeeting: false,
      isActive: true,
    };
    const transaction = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      systemMetadata: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
      },
      mediaType: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(media),
      },
      pricingConfigurationVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'draft-id',
          version: 7,
          status: 'DRAFT',
          rules: draftRules,
        }),
        update: jest
          .fn()
          .mockImplementation(({ data }) =>
            Promise.resolve({ id: 'draft-id', version: 7, ...data }),
          ),
        updateMany: jest.fn(),
        create: jest.fn(),
      },
      adminAuditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const listPricedMediaTypes = jest.fn();
    const catalog = service(
      {
        $transaction: jest.fn(
          (callback: (client: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
      },
      { validateCatalogReferences: jest.fn().mockResolvedValue(undefined) },
      { listPricedMediaTypes },
    );

    await expect(
      catalog.createMedia(actor, {
        code: 'A3_SHEETS',
        displayName: 'Листы A3',
        kind: 'SEPARATE_SHEETS',
        requiresMeeting: false,
        priceKgs: '0.00',
        operationId: 'tg:2:catalog:media',
        target: 'DRAFT',
      }),
    ).resolves.toMatchObject({ state: 'ADDED_TO_DRAFT', publishedVersion: 7 });
    const update = transaction.pricingConfigurationVersion.update.mock
      .calls[0]?.[0] as {
      data: { status?: string; rules: { mediaPrices: Record<string, string> } };
    };
    expect(update.data.status).toBeUndefined();
    expect(update.data.rules.mediaPrices).toEqual({ 'media-id': '0' });
    expect(update.data.rules.tariffPricesByVersion).toEqual({ tariff: '20' });
    expect(
      transaction.pricingConfigurationVersion.updateMany,
    ).not.toHaveBeenCalled();
    expect(
      transaction.pricingConfigurationVersion.create,
    ).not.toHaveBeenCalled();
    expect(listPricedMediaTypes).not.toHaveBeenCalled();
  });

  it('refuses add-to-draft when the draft disappeared', async () => {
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

    await expect(
      catalog.createTool(actor, { ...toolInput(), target: 'DRAFT' }),
    ).rejects.toThrow('CATALOG_DRAFT_NOT_FOUND');
  });
});
