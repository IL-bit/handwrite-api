import { jest } from '@jest/globals';
import { CatalogBootstrapService } from './catalog-bootstrap.service.js';

const INITIAL_CATALOG = {
  CATALOG_INITIAL_TOOL_CODE: 'TEST_TOOL',
  CATALOG_INITIAL_TOOL_DISPLAY_NAME: 'Test tool',
  CATALOG_INITIAL_TOOL_TYPE: 'PEN',
  CATALOG_INITIAL_TOOL_COLOR: 'Test color',
  CATALOG_INITIAL_TOOL_MAIN_TEXT_PRICE_KGS: '0',
  CATALOG_INITIAL_TOOL_HEADINGS_PRICE_KGS: '0',
  CATALOG_INITIAL_TOOL_LABELS_PRICE_KGS: '0',
  CATALOG_INITIAL_TOOL_EMPHASIS_PRICE_KGS: '0',
  CATALOG_INITIAL_TOOL_DRAWINGS_PRICE_KGS: '0',
  CATALOG_INITIAL_MEDIA_CODE: 'TEST_SHEETS',
  CATALOG_INITIAL_MEDIA_DISPLAY_NAME: 'Test sheets',
  CATALOG_INITIAL_MEDIA_PRICE_KGS: '0',
} as const;

function service(
  values: Record<string, string | undefined>,
  prisma: Record<string, unknown> = {},
) {
  return new CatalogBootstrapService(
    prisma as never,
    {
      get: jest.fn((key: string) => values[key]),
    } as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

describe('CatalogBootstrapService release identity', () => {
  it('fails closed on a clean database when owner-approved Standard catalog values are absent', async () => {
    const transaction = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      systemMetadata: { findUnique: jest.fn().mockResolvedValue(null) },
      user: { upsert: jest.fn().mockResolvedValue({ id: 'admin' }) },
      tariff: { count: jest.fn().mockResolvedValue(0) },
      tool: { count: jest.fn().mockResolvedValue(0) },
      mediaType: { count: jest.fn().mockResolvedValue(0) },
      pricingConfigurationVersion: { count: jest.fn().mockResolvedValue(0) },
    };
    const bootstrap = service(
      {},
      {
        $transaction: jest.fn(
          (callback: (client: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
      },
    );

    await expect(bootstrap.reconcile(1n)).rejects.toThrow(
      'CATALOG_INITIAL_STANDARD_NOT_CONFIGURED',
    );
  });

  it('accepts explicit zero prices and includes owner values in the release marker', () => {
    const first = service(INITIAL_CATALOG).releaseIdentity();
    const changed = service({
      ...INITIAL_CATALOG,
      CATALOG_INITIAL_MEDIA_PRICE_KGS: '5',
    }).releaseIdentity();

    expect(first.initialCatalogChecksum).toMatch(/^[a-f0-9]{64}$/u);
    expect(changed.initialCatalogChecksum).not.toBe(
      first.initialCatalogChecksum,
    );
  });

  it('does not require seed values again after the same release was applied', async () => {
    const identity = service({}).releaseIdentity();
    const transaction = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      systemMetadata: {
        findUnique: jest.fn().mockResolvedValue({ value: identity }),
      },
    };
    const bootstrap = service(
      {},
      {
        $transaction: jest.fn(
          (callback: (client: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
      },
    );

    await expect(bootstrap.reconcile(1n)).resolves.toEqual({
      changed: false,
      pricingPublished: false,
    });
  });
});
