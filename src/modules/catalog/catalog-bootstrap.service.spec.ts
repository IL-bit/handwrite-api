import { jest } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { checksum, validatePricingRules } from '../pricing/pricing-rules.js';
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
      inter: CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.systemCoefficient,
      montserrat:
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.systemCoefficient,
      CUSTOM_DEFAULT:
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.customDefaultCoefficient,
    },
    customHandwritingSetupPrices: {
      CUSTOM_DEFAULT:
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing
          .customDefaultSetupPriceKgs,
    },
    urgencyCoefficients: { STANDARD: '1' },
    minimumOrderKgs: CATALOG_BOOTSTRAP_MANIFEST.minimumOrderKgs as
      string | undefined,
    roundingPolicy: CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy,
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
    expect(CATALOG_BOOTSTRAP_MANIFEST.media).toHaveLength(5);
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

  it('pins the prices approved on 2026-12-17', () => {
    expect(CATALOG_BOOTSTRAP_MANIFEST).toMatchObject({
      release: '2026-12-17.1',
      handwritingPricing: {
        systemCoefficient: '1.0',
        customDefaultCoefficient: '1.2',
        customDefaultSetupPriceKgs: '150',
      },
      defaultRoundingPolicy: { mode: 'UP', scale: 0 },
      minimumOrderKgs: '150',
    });
    expect(
      CATALOG_BOOTSTRAP_MANIFEST.tariffs.map(({ code, pricePerPageKgs }) => [
        code,
        pricePerPageKgs,
      ]),
    ).toEqual([
      ['BASIC', '18'],
      ['MEDICAL', '20'],
      ['DRAFTING', '25'],
    ]);
    expect(
      CATALOG_BOOTSTRAP_MANIFEST.media.map(({ code, priceKgs }) => [
        code,
        priceKgs,
      ]),
    ).toEqual([
      ['A4_SHEETS', '0'],
      ['A5_SHEETS', '0'],
      ['NOTEBOOK_48', '55'],
      ['NOTEBOOK_12', '20'],
      ['CLIENT_MEDIA', '80'],
    ]);
  });

  it.each([undefined, '100'])(
    'detects a published minimum order of %s as drift',
    async (minimum) => {
      const data = fixture();
      data.published.rules.minimumOrderKgs = minimum;
      const { bootstrap } = createService(data);

      await expect(bootstrap.preview()).resolves.toMatchObject({
        state: 'DRIFTED',
        changes: [
          expect.objectContaining({ code: 'PRICING_MINIMUM_ORDER_INVALID' }),
        ],
      });
      await expect(bootstrap.verify()).rejects.toThrow(
        'CATALOG_VERIFY_PRICING_SCHEMA_FAILED',
      );
    },
  );

  it('releases new prices as new versions and only closes the old ones', async () => {
    const data = fixture();
    (data as { marker: unknown }).marker = null;
    data.tariffs[0]!.versions[0]!.pricePerPageKgs = new Prisma.Decimal('15');
    data.published.rules.minimumOrderKgs = undefined;
    data.published.checksum = checksum(data.published.rules);
    const previousRules = structuredClone(data.published.rules);
    const tariffVersion = {
      findFirst: jest.fn(({ where }: { where: { tariffId: string } }) =>
        Promise.resolve(
          data.tariffs.find(({ id }) => id === where.tariffId)!.versions[0],
        ),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      aggregate: jest.fn().mockResolvedValue({ _max: { version: 1 } }),
      create: jest.fn(({ data: row }: { data: Record<string, unknown> }) => {
        const created = { ...data.tariffs[0]!.versions[0]!, ...row };
        created.id = 'tariff-version-new';
        created.pricePerPageKgs = new Prisma.Decimal(
          row.pricePerPageKgs as string,
        );
        data.tariffs[0]!.versions = [created];
        return Promise.resolve(created);
      }),
    };
    const pricing = {
      findFirst: jest.fn(({ where }: { where: { status: string } }) =>
        Promise.resolve(where.status === 'PUBLISHED' ? data.published : null),
      ),
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _max: { version: 4 } }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn(({ data: row }: { data: Record<string, unknown> }) => {
        data.published = { id: 'pricing-new', ...row } as never;
        return Promise.resolve(data.published);
      }),
    };
    const { bootstrap, prisma } = createService(data);
    Object.assign(prisma.systemMetadata, {
      findUnique: jest.fn(() => Promise.resolve(data.marker)),
      upsert: jest.fn(({ create }: { create: { value: never } }) => {
        data.marker = { value: create.value };
        return Promise.resolve(create);
      }),
    });
    Object.assign(prisma.tariff, {
      upsert: jest.fn(({ where }: { where: { code: string } }) =>
        Promise.resolve(data.tariffs.find(({ code }) => code === where.code)),
      ),
    });
    Object.assign(prisma.tool, {
      upsert: jest.fn().mockResolvedValue(data.tools[0] as never),
    });
    Object.assign(prisma.mediaType, {
      upsert: jest.fn(({ where }: { where: { code: string } }) =>
        Promise.resolve(data.media.find(({ code }) => code === where.code)),
      ),
    });
    Object.assign(prisma.pricingConfigurationVersion, pricing);
    const transaction = {
      ...prisma,
      tariffVersion,
      user: { upsert: jest.fn().mockResolvedValue({ id: 'admin-id' }) },
      adminAuditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementation(((
      callback: (client: unknown) => Promise<unknown>,
    ) => callback(transaction)) as never);
    (
      bootstrap as unknown as { pricingConfiguration: unknown }
    ).pricingConfiguration = {
      validateCatalogReferences: jest.fn().mockResolvedValue(undefined),
    };

    await expect(bootstrap.reconcile(1n)).resolves.toMatchObject({
      changed: true,
      pricingPublished: true,
      pricingVersion: 5,
    });

    // BASIC gets one new version; the old row only receives validTo.
    expect(tariffVersion.create).toHaveBeenCalledTimes(1);
    expect(tariffVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ version: 2, pricePerPageKgs: '18' }),
    });
    expect(tariffVersion.updateMany).toHaveBeenCalledTimes(1);
    expect(tariffVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { validTo: expect.any(Date) } }),
    );
    expect(pricing.updateMany).toHaveBeenCalledWith({
      where: { status: 'PUBLISHED' },
      data: { status: 'RETIRED' },
    });
    expect(pricing.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        version: 5,
        rules: expect.objectContaining({
          minimumOrderKgs: '150',
          roundingPolicy: { mode: 'UP', scale: 0 },
          tariffPricesByVersion: expect.objectContaining({
            'tariff-version-new': '18',
          }),
        }),
      }),
    });
    expect(previousRules.tariffPricesByVersion).not.toHaveProperty(
      'tariff-version-new',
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

  it('keeps an owner-published Express when it republishes the price', async () => {
    const data = fixture();
    const rules = validatePricingRules({
      ...data.published.rules,
      schemaVersion: 4,
      urgencyCoefficients: { STANDARD: '1', EXPRESS: '1.5' },
    });
    const published = { version: 5, rules, checksum: checksum(rules) };
    const transaction = {
      pricingConfigurationVersion: {
        findFirst: jest.fn().mockResolvedValue(published),
      },
    };
    const bootstrap = new CatalogBootstrapService(
      {} as never,
      {} as never,
      { validateCatalogReferences: jest.fn() } as never,
      { get: jest.fn().mockReturnValue('1') } as never,
    );
    const publish = (
      bootstrap as unknown as {
        publishPricing(...args: unknown[]): Promise<unknown>;
      }
    ).publishPricing.bind(bootstrap);

    await expect(
      publish(
        transaction,
        { id: 'admin' },
        Object.fromEntries(
          CATALOG_BOOTSTRAP_MANIFEST.tariffs.map(({ code }, index) => [
            code,
            `tariff-version-${index}`,
          ]),
        ),
        { INTER: 'inter', MONTSERRAT: 'montserrat' },
        { BLUE_PEN: 'blue-pen' },
        Object.fromEntries(
          CATALOG_BOOTSTRAP_MANIFEST.media.map(({ code }) => [
            code,
            code.toLowerCase(),
          ]),
        ),
      ),
    ).resolves.toEqual({ created: false, version: 5 });
  });
});
