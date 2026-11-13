import { jest } from '@jest/globals';
import {
  ContentCategory,
  ToolType,
  UserRole,
} from '../../generated/prisma/enums.js';
import { CatalogPricingAdminService } from './catalog-pricing-admin.service.js';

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
};

function toolInput() {
  return {
    code: 'BLUE_PEN',
    displayName: 'Синяя ручка',
    type: ToolType.PEN,
    color: 'Синий',
    operationId: 'tg:1:catalog:tool',
    charges: {
      [ContentCategory.MAIN_TEXT]: '5,50',
      [ContentCategory.HEADINGS]: '5,50',
      [ContentCategory.EMPHASIS]: '0',
    },
  };
}

describe('CatalogPricingAdminService', () => {
  it.each(['-1', 'NaN', '1e3', '1 000', '1000000.01'])(
    'rejects invalid surcharge %s before changing the catalog',
    async (price) => {
      const createDraft = jest.fn();
      const service = new CatalogPricingAdminService(
        {} as never,
        {} as never,
        { createDraft } as never,
      );
      const input = toolInput();
      input.charges.MAIN_TEXT = price;

      await expect(service.createTool(actor, input)).rejects.toThrow(
        /Доплата/u,
      );
      expect(createDraft).not.toHaveBeenCalled();
    },
  );

  it('creates an inactive tool and writes all supported charges to one draft update', async () => {
    const setToolCharges = jest.fn().mockResolvedValue({});
    const service = new CatalogPricingAdminService(
      {
        tool: { findUnique: jest.fn().mockResolvedValue(null) },
      } as never,
      { createTool: jest.fn().mockResolvedValue(tool) } as never,
      {
        createDraft: jest.fn().mockResolvedValue({
          id: 'draft-id',
          version: 2,
          rules: { schemaVersion: 1 },
        }),
        setToolCharges,
      } as never,
    );

    await expect(service.createTool(actor, toolInput())).resolves.toEqual(
      expect.objectContaining({
        state: 'CREATED_WITH_DRAFT_PRICE',
        item: tool,
        draftVersion: 2,
      }),
    );
    expect(setToolCharges).toHaveBeenCalledWith(
      actor,
      'draft-id',
      'tool-id',
      {
        MAIN_TEXT: '5.5',
        HEADINGS: '5.5',
        EMPHASIS: '0',
      },
      'tg:1:catalog:tool',
    );
  });

  it('does not duplicate an existing tool or identical draft rules', async () => {
    const setToolCharges = jest.fn();
    const createTool = jest.fn();
    const service = new CatalogPricingAdminService(
      {
        tool: { findUnique: jest.fn().mockResolvedValue(tool) },
      } as never,
      { createTool } as never,
      {
        createDraft: jest.fn().mockResolvedValue({
          id: 'draft-id',
          version: 2,
          rules: {
            toolChargesByToolAndCategory: {
              'tool-id:MAIN_TEXT': '5.5',
              'tool-id:HEADINGS': '5.5',
              'tool-id:EMPHASIS': '0',
            },
          },
        }),
        setToolCharges,
      } as never,
    );

    const result = await service.createTool(actor, toolInput());

    expect(result.state).toBe('ALREADY_CREATED_WITH_SAME_RULE');
    expect(createTool).not.toHaveBeenCalled();
    expect(setToolCharges).not.toHaveBeenCalled();
  });

  it('keeps the new item unavailable and returns a retryable partial state', async () => {
    const auditCreate = jest.fn().mockResolvedValue({});
    const notificationUpsert = jest.fn().mockResolvedValue({});
    const service = new CatalogPricingAdminService(
      {
        tool: { findUnique: jest.fn().mockResolvedValue(null) },
        adminAuditEvent: { create: auditCreate },
        botNotification: { upsert: notificationUpsert },
      } as never,
      { createTool: jest.fn().mockResolvedValue(tool) } as never,
      {
        createDraft: jest.fn().mockResolvedValue({
          id: 'draft-id',
          version: 2,
          rules: {},
        }),
        setToolCharges: jest.fn().mockRejectedValue(new Error('stale draft')),
      } as never,
    );

    const result = await service.createTool(actor, toolInput());

    expect(result.state).toBe('CREATED_PRICE_PENDING_RETRY');
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'CATALOG_PRICE_PENDING',
        entityId: 'tool-id',
        metadata: {
          operationId: 'tg:1:catalog:tool',
          draftVersion: 2,
        },
      }),
    });
    expect(notificationUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          idempotencyKey: 'catalog-price-pending:tg:1:catalog:tool',
        },
      }),
    );
  });

  it('stores an explicit zero media price instead of omitting the rule', async () => {
    const media = {
      id: 'media-id',
      code: 'NOTEBOOK',
      displayName: 'Тетрадь клиента',
      requiresMeeting: true,
    };
    const setMediaPrice = jest.fn().mockResolvedValue({});
    const service = new CatalogPricingAdminService(
      {
        mediaType: { findUnique: jest.fn().mockResolvedValue(null) },
      } as never,
      { createMediaType: jest.fn().mockResolvedValue(media) } as never,
      {
        createDraft: jest.fn().mockResolvedValue({
          id: 'draft-id',
          version: 3,
          rules: {},
        }),
        setMediaPrice,
      } as never,
    );

    const result = await service.createMedia(actor, {
      code: 'NOTEBOOK',
      displayName: 'Тетрадь клиента',
      requiresMeeting: true,
      priceKgs: '0',
      operationId: 'tg:2:catalog:media',
    });

    expect(result.state).toBe('CREATED_WITH_DRAFT_PRICE');
    expect(setMediaPrice).toHaveBeenCalledWith(
      actor,
      'draft-id',
      'media-id',
      '0',
      'tg:2:catalog:media',
    );
  });
});
