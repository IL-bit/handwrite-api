import { jest } from '@jest/globals';
import { ContentCategory, UserRole } from '../../generated/prisma/enums.js';
import { CatalogQueryService } from './catalog-query.service.js';

describe('CatalogQueryService', () => {
  it('uses the published pricing projection for the current tariff query', async () => {
    const findFirst = jest.fn(({ where }: { where: { status: string } }) =>
      where.status === 'PUBLISHED'
        ? {
            id: 'published-id',
            version: 4,
            rules: {
              tariffPricesByVersion: {
                current: '10',
                scheduled: '12',
              },
            },
          }
        : null,
    );
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new CatalogQueryService({
      pricingConfigurationVersion: { findFirst },
      tariffVersion: { findMany },
    } as never);
    const at = new Date('2026-11-13T03:00:00.000Z');

    await service.listPublishedTariffs(at);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: ['current', 'scheduled'] },
          validFrom: { lte: at },
          OR: [{ validTo: null }, { validTo: { gt: at } }],
        }),
      }),
    );
  });

  it('offers only active tools with an explicit published category rule', async () => {
    const findFirst = jest.fn(({ where }: { where: { status: string } }) =>
      where.status === 'PUBLISHED'
        ? {
            id: 'published-id',
            version: 1,
            rules: {
              toolChargesByToolAndCategory: {
                'priced-tool:MAIN_TEXT': '0',
              },
            },
          }
        : null,
    );
    const service = new CatalogQueryService({
      pricingConfigurationVersion: { findFirst },
      tool: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'priced-tool', isActive: true },
          { id: 'missing-rule', isActive: true },
        ]),
      },
    } as never);

    const tools = await service.listPricedTools(ContentCategory.MAIN_TEXT);

    expect(tools).toEqual([
      { id: 'priced-tool', isActive: true, priceKgs: '0' },
    ]);
  });

  it('offers arbitrary media codes by typed kind and accepts an explicit zero price', async () => {
    const findFirst = jest.fn(({ where }: { where: { status: string } }) =>
      where.status === 'PUBLISHED'
        ? {
            id: 'published-id',
            version: 2,
            rules: { mediaPrices: { 'custom-media': '0' } },
          }
        : {
            id: 'draft-id',
            version: 3,
            rules: { mediaPrices: { 'draft-only': '10' } },
          },
    );
    const service = new CatalogQueryService({
      pricingConfigurationVersion: { findFirst },
      mediaType: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'custom-media',
            code: 'A4_SERVICE_MATERIAL',
            kind: 'SEPARATE_SHEETS',
            isActive: true,
          },
          {
            id: 'draft-only',
            code: 'OWN_PAD',
            kind: 'CLIENT_NOTEBOOK',
            isActive: true,
          },
        ]),
      },
    } as never);

    await expect(service.listPricedMediaTypes()).resolves.toEqual([
      expect.objectContaining({
        id: 'custom-media',
        code: 'A4_SERVICE_MATERIAL',
        kind: 'SEPARATE_SHEETS',
        priceKgs: '0',
      }),
    ]);
  });

  it('returns ready system fonts first and queries custom fonts by owner', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 'montserrat-id',
          systemCode: 'MONTSERRAT',
          name: 'A renamed Montserrat',
          ownerId: null,
        },
        {
          id: 'inter-id',
          systemCode: 'INTER',
          name: 'Z renamed Inter',
          ownerId: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'own-custom-id',
          systemCode: null,
          name: 'Мой шрифт',
          ownerId: 'user-id',
        },
      ]);
    const service = new CatalogQueryService({
      handwritingProfile: { findMany },
    } as never);
    const user = {
      id: 'user-id',
      role: UserRole.CLIENT,
      isBlocked: false,
    } as never;

    const profiles = await service.listHandwritingProfiles(user);

    expect(profiles.map(({ id }) => id)).toEqual([
      'inter-id',
      'montserrat-id',
      'own-custom-id',
    ]);
    expect(findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          systemCode: { in: ['INTER', 'MONTSERRAT'] },
          assets: { some: { status: 'ACTIVE' } },
        }),
      }),
    );
    expect(findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          ownerId: 'user-id',
          type: 'CUSTOM',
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
      }),
    );
  });
});
