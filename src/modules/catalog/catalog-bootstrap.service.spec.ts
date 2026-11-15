import { jest } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { checksum } from '../pricing/pricing-rules.js';
import {
  CATALOG_BOOTSTRAP_MANIFEST,
  CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
} from './catalog-bootstrap.manifest.js';
import { CatalogBootstrapService } from './catalog-bootstrap.service.js';

function fixture() {
  const tariffVersions = CATALOG_BOOTSTRAP_MANIFEST.tariffs.map(
    (definition, index) => ({
      id: `tariff-version-${index}`,
      displayName: definition.displayName,
      description: definition.description,
      pricePerPageKgs: new Prisma.Decimal(definition.pricePerPageKgs),
      includedDrawingType: definition.includedDrawingType,
      includedDrawingCount: definition.includedDrawingCount,
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: null,
    }),
  );
  const tariffs = CATALOG_BOOTSTRAP_MANIFEST.tariffs.map(
    (definition, index) => ({
      id: `tariff-${index}`,
      code: definition.code,
      isActive: true,
      versions: [tariffVersions[index]!],
    }),
  );
  const tools = CATALOG_BOOTSTRAP_MANIFEST.tools.map((definition) => ({
    id: 'blue-pen',
    code: definition.code,
    displayName: definition.displayName,
    type: definition.type,
    color: definition.color,
    variant: definition.variant,
    sortOrder: definition.sortOrder,
    isActive: true,
  }));
  const media = CATALOG_BOOTSTRAP_MANIFEST.media.map((definition) => ({
    id: definition.code.toLowerCase(),
    code: definition.code,
    displayName: definition.displayName,
    kind: definition.kind,
    requiresMeeting: definition.requiresMeeting,
    metadata: definition.metadata,
    isActive: true,
  }));
  const profiles = CATALOG_BOOTSTRAP_MANIFEST.systemFontAssets.map(
    (definition) => ({
      id: definition.code.toLowerCase(),
      systemCode: definition.code,
      status: 'ACTIVE',
      assets: [
        { sha256: loadSystemHandwritingAsset(definition.code).checksum },
      ],
    }),
  );
  const rules = {
    schemaVersion: 3,
    quoteValidityMinutes: 60,
    tariffPricesByVersion: Object.fromEntries(
      CATALOG_BOOTSTRAP_MANIFEST.tariffs.map((definition, index) => [
        tariffVersions[index]!.id,
        definition.pricePerPageKgs,
      ]),
    ),
    drawingPricePerExtraByTariffVersion: Object.fromEntries(
      CATALOG_BOOTSTRAP_MANIFEST.tariffs.map((definition, index) => [
        tariffVersions[index]!.id,
        definition.drawingPricePerExtraKgs,
      ]),
    ),
    toolChargesByToolAndCategory: Object.fromEntries(
      Object.entries(CATALOG_BOOTSTRAP_MANIFEST.tools[0].chargesByCategory).map(
        ([category, value]) => [`blue-pen:${category}`, value],
      ),
    ),
    mediaPrices: Object.fromEntries(
      CATALOG_BOOTSTRAP_MANIFEST.media.map((definition) => [
        definition.code.toLowerCase(),
        definition.priceKgs,
      ]),
    ),
    handwritingCoefficients: {
      inter: '1.1',
      montserrat: '1.1',
      CUSTOM_DEFAULT: '1',
    },
    customHandwritingSetupPrices: { CUSTOM_DEFAULT: '0' },
    urgencyCoefficients: { STANDARD: '1' },
    roundingPolicy: { mode: 'HALF_UP', scale: 2 },
  };
  return {
    marker: {
      value: {
        release: CATALOG_BOOTSTRAP_MANIFEST.release,
        manifestChecksum: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM,
      },
    },
    tariffs,
    tools,
    media,
    profiles,
    published: { version: 4, rules, checksum: checksum(rules) },
    draft: null,
  };
}

function createService(data = fixture()) {
  const client = {
    $executeRaw: jest.fn(),
    systemMetadata: { findUnique: jest.fn().mockResolvedValue(data.marker) },
    tariff: { findMany: jest.fn().mockResolvedValue(data.tariffs) },
    tool: { findMany: jest.fn().mockResolvedValue(data.tools) },
    mediaType: { findMany: jest.fn().mockResolvedValue(data.media) },
    handwritingProfile: {
      findMany: jest.fn().mockResolvedValue(data.profiles),
    },
    pricingConfigurationVersion: {
      findFirst: jest.fn(({ where }: { where: { status: string } }) =>
        Promise.resolve(
          where.status === 'PUBLISHED' ? data.published : data.draft,
        ),
      ),
    },
  };
  const prisma = {
    ...client,
    $transaction: jest.fn(
      (callback: (transaction: typeof client) => Promise<unknown>) =>
        callback(client),
    ),
  };
  return {
    bootstrap: new CatalogBootstrapService(
      prisma as never,
      { ensureSystemResources: jest.fn() } as never,
      {} as never,
      { get: jest.fn().mockReturnValue('1') } as never,
    ),
    prisma,
  };
}

describe('CatalogBootstrapService', () => {
  it('uses the canonical versioned manifest without pricing environment values', () => {
    const { bootstrap } = createService();

    expect(bootstrap.releaseIdentity()).toEqual({
      release: CATALOG_BOOTSTRAP_MANIFEST.release,
      manifestChecksum: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(CATALOG_BOOTSTRAP_MANIFEST.media).toHaveLength(4);
    expect(
      CATALOG_BOOTSTRAP_MANIFEST.media.find(({ code }) => code === 'A4_SHEETS')
        ?.priceKgs,
    ).toBe('0');
  });

  it('returns NOOP only after checking canonical invariants', async () => {
    const { bootstrap, prisma } = createService();

    await expect(bootstrap.reconcile(1n)).resolves.toMatchObject({
      changed: false,
      state: 'HEALTHY',
      pricingVersion: 4,
    });
    expect(prisma.tariff.findMany).toHaveBeenCalledTimes(3);
  });

  it('detects A4 drift even when the marker matches', async () => {
    const data = fixture();
    data.media.find(({ code }) => code === 'A4_SHEETS')!.isActive = false;
    const { bootstrap } = createService(data);

    await expect(bootstrap.preview()).resolves.toMatchObject({
      state: 'DRIFTED',
      changes: expect.arrayContaining([
        expect.objectContaining({ code: 'A4_MEDIA_INACTIVE' }),
      ]),
    });
    await expect(bootstrap.reconcile(1n)).rejects.toThrow(
      'CATALOG_RELEASE_DRIFTED',
    );
  });

  it('returns the exact A4 verify code for a missing published zero rule', async () => {
    const data = fixture();
    delete data.published.rules.mediaPrices.a4_sheets;
    data.published.checksum = checksum(data.published.rules);
    const { bootstrap } = createService(data);

    await expect(bootstrap.verify()).rejects.toThrow(
      'CATALOG_VERIFY_A4_PRICE_MISSING',
    );
  });

  it('keeps an explicit repair idempotent once the release is healthy', async () => {
    const { bootstrap } = createService();
    const admin = {
      id: 'admin-id',
      telegramId: 1n,
      role: UserRole.ADMIN,
      isBlocked: false,
    } as never;

    await expect(bootstrap.repair(admin)).resolves.toMatchObject({
      changed: false,
      pricingVersion: 4,
    });
    await expect(bootstrap.repair(admin)).resolves.toMatchObject({
      changed: false,
      pricingVersion: 4,
    });
  });

  it('reports the precise verify code without throwing for diagnostics', async () => {
    const data = fixture();
    data.published.rules.mediaPrices.a4_sheets = '5';
    data.published.checksum = checksum(data.published.rules);
    const { bootstrap } = createService(data);

    await expect(bootstrap.verifyCode()).resolves.toBe(
      'CATALOG_VERIFY_A4_PRICE_NOT_ZERO',
    );
  });

  it('treats a published "0.00" A4 price as the same free rule', async () => {
    const data = fixture();
    data.published.rules.mediaPrices.a4_sheets = '0.00';
    data.published.checksum = checksum(data.published.rules);
    const { bootstrap } = createService(data);

    await expect(bootstrap.verifyCode()).resolves.toBe('CATALOG_VERIFY_OK');
  });

  it('reports NOT_APPLIED as marker missing during verify', async () => {
    const data = fixture();
    (data as { marker: unknown }).marker = null;
    const { bootstrap } = createService(data);

    await expect(bootstrap.verify()).rejects.toThrow(
      'CATALOG_RELEASE_MARKER_MISSING',
    );
  });

  it('records only a safe error code for the diagnostics screen', async () => {
    const { bootstrap, prisma } = createService();
    const upsert = jest.fn().mockResolvedValue({});
    (prisma.systemMetadata as Record<string, unknown>).upsert = upsert;

    await expect(
      bootstrap.recordFailure(
        'deploy-release',
        new Error('connect postgres://user:secret@host/db failed'),
      ),
    ).resolves.toBe('CATALOG_RELEASE_FAILED');
    await expect(
      bootstrap.recordFailure(
        'deploy-release',
        new Error('CATALOG_RELEASE_DRIFTED'),
      ),
    ).resolves.toBe('CATALOG_RELEASE_DRIFTED');
    expect(JSON.stringify(upsert.mock.calls)).not.toContain('secret');
  });

  it('never throws from recordFailure when the database is unreachable', async () => {
    const { bootstrap, prisma } = createService();
    (prisma.systemMetadata as Record<string, unknown>).upsert = jest
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(
      bootstrap.recordFailure(
        'deploy-verify',
        new Error('X'),
        'CATALOG_VERIFY_FAILED',
      ),
    ).resolves.toBe('CATALOG_VERIFY_FAILED');
  });

  it('exposes marker, versions and last error in diagnostics', async () => {
    const { bootstrap, prisma } = createService();
    prisma.systemMetadata.findUnique = jest.fn(
      ({ where }: { where: { key: string } }) =>
        Promise.resolve(
          where.key === 'catalog-release:last-error'
            ? {
                value: {
                  code: 'CATALOG_RELEASE_DRIFTED',
                  operation: 'deploy-release',
                  at: '2026-11-15T00:00:00.000Z',
                },
              }
            : fixture().marker,
        ),
    ) as never;

    await expect(bootstrap.diagnostics()).resolves.toMatchObject({
      preview: { state: 'HEALTHY', publishedVersion: 4 },
      marker: {
        release: CATALOG_BOOTSTRAP_MANIFEST.release,
        checksumPrefix: CATALOG_BOOTSTRAP_MANIFEST_CHECKSUM.slice(0, 12),
      },
      verifyCode: 'CATALOG_VERIFY_OK',
      lastError: { code: 'CATALOG_RELEASE_DRIFTED' },
    });
  });
});
