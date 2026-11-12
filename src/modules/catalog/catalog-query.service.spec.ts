import { jest } from '@jest/globals';
import { ContentCategory } from '../../generated/prisma/enums.js';
import { CatalogQueryService } from './catalog-query.service.js';

describe('CatalogQueryService', () => {
  it('uses the published pricing projection for the current tariff query', async () => {
    const findFirst = jest.fn(
      async ({ where }: { where: { status: string } }) =>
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
    const findFirst = jest.fn(
      async ({ where }: { where: { status: string } }) =>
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

    expect(tools).toEqual([{ id: 'priced-tool', isActive: true }]);
  });
});
