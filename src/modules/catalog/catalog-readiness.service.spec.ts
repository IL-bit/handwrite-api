import { CatalogIssueSeverity } from '../../generated/prisma/enums.js';
import { Prisma } from '../../generated/prisma/client.js';
import { jest } from '@jest/globals';
import { CatalogReadinessService } from './catalog-readiness.service.js';
import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { CATALOG_BOOTSTRAP_MANIFEST } from './catalog-bootstrap.manifest.js';

const now = new Date('2026-11-12T12:00:00.000Z');

function fixture() {
  const tariffVersions = Object.fromEntries(
    CATALOG_BOOTSTRAP_MANIFEST.tariffs.map((definition) => [
      definition.code,
      {
        id: `tariff-${definition.code.toLowerCase()}-version`,
        displayName: definition.displayName,
        description: definition.description,
        pricePerPageKgs: new Prisma.Decimal(definition.pricePerPageKgs),
        includedDrawingType: definition.includedDrawingType,
        includedDrawingCount: definition.includedDrawingCount,
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
      },
    ]),
  );
  const profiles = [
    {
      id: 'inter',
      systemCode: 'INTER',
      status: 'ACTIVE',
      formatVersion: 1,
      assets: [
        {
          schemaVersion: 1,
          sha256: loadSystemHandwritingAsset('INTER').checksum,
        },
      ],
    },
    {
      id: 'montserrat',
      systemCode: 'MONTSERRAT',
      status: 'ACTIVE',
      formatVersion: 1,
      assets: [
        {
          schemaVersion: 1,
          sha256: loadSystemHandwritingAsset('MONTSERRAT').checksum,
        },
      ],
    },
  ];
  const tool = {
    id: 'tool',
    code: 'BLUE_PEN',
    isActive: true,
    displayName: 'Синяя ручка',
  };
  const media = CATALOG_BOOTSTRAP_MANIFEST.media.map((definition) => ({
    id: definition.code.toLowerCase(),
    code: definition.code,
    kind: definition.kind,
    requiresMeeting: definition.requiresMeeting,
    isActive: true,
    displayName: definition.displayName,
  }));
  const toolRules = Object.fromEntries(
    ['MAIN_TEXT', 'HEADINGS', 'LABELS', 'EMPHASIS', 'DRAWINGS'].map(
      (category) => [`tool:${category}`, '0'],
    ),
  );
  const rules = {
    schemaVersion: 3,
    quoteValidityMinutes: 60,
    tariffPricesByVersion: Object.fromEntries(
      CATALOG_BOOTSTRAP_MANIFEST.tariffs.map((definition) => [
        tariffVersions[definition.code]!.id,
        definition.pricePerPageKgs,
      ]),
    ),
    drawingPricePerExtraByTariffVersion: Object.fromEntries(
      CATALOG_BOOTSTRAP_MANIFEST.tariffs.map((definition) => [
        tariffVersions[definition.code]!.id,
        definition.drawingPricePerExtraKgs,
      ]),
    ),
    toolChargesByToolAndCategory: toolRules,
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
    published: { id: 'pricing', version: 1, rules },
    draft: null,
    tariffs: CATALOG_BOOTSTRAP_MANIFEST.tariffs.map((definition) => ({
      id: `tariff-${definition.code.toLowerCase()}`,
      code: definition.code,
      isActive: true,
      versions: [tariffVersions[definition.code]!],
    })),
    tools: [tool],
    media,
    profiles,
  };
}

function service(data = fixture()) {
  const prisma = {
    pricingConfigurationVersion: {
      findFirst: jest.fn(({ where }: { where: { status: string } }) =>
        where.status === 'PUBLISHED' ? data.published : data.draft,
      ),
    },
    tariff: { findMany: jest.fn().mockResolvedValue(data.tariffs) },
    tool: { findMany: jest.fn().mockResolvedValue(data.tools) },
    mediaType: { findMany: jest.fn().mockResolvedValue(data.media) },
    handwritingProfile: {
      findMany: jest.fn().mockResolvedValue(data.profiles),
    },
  };
  return new CatalogReadinessService(
    prisma as never,
    {
      get: jest.fn().mockReturnValue(undefined),
    } as never,
  );
}

describe('CatalogReadinessService', () => {
  it('reports a healthy standard catalog from one source of truth', async () => {
    await expect(service().check(now)).resolves.toEqual(
      expect.objectContaining({ ready: true, issues: [] }),
    );
  });

  it('blocks a canonical tariff value that differs from the approved release', async () => {
    const data = fixture();
    data.tariffs[0]!.versions[0]!.displayName = 'Стандарт владельца';
    data.tariffs[0]!.versions[0]!.pricePerPageKgs = new Prisma.Decimal('19');
    data.published.rules.tariffPricesByVersion[
      data.tariffs[0]!.versions[0]!.id
    ] = '19';

    const report = await service(data).check(now);

    expect(report.ready).toBe(false);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'CANONICAL_TARIFF_RULE_INVALID' }),
      ]),
    );
  });

  it.each([undefined, '100'])(
    'blocks a published minimum order of %s',
    async (minimum) => {
      const data = fixture();
      data.published.rules.minimumOrderKgs = minimum;

      const report = await service(data).check(now);

      expect(report.ready).toBe(false);
      expect(report.issues).toEqual([
        expect.objectContaining({
          code: 'CANONICAL_MINIMUM_ORDER_INVALID',
          title: 'Минимальный заказ должен быть 150 сом',
          severity: CatalogIssueSeverity.BLOCKING,
        }),
      ]);
    },
  );

  it('blocks orders when published pricing is missing', async () => {
    const data = fixture();
    data.published = null as never;

    const report = await service(data).check(now);

    expect(report.ready).toBe(false);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'PUBLISHED_PRICING_MISSING',
          severity: CatalogIssueSeverity.BLOCKING,
          repairAction: 'admin:catalog:release:preview',
        }),
      ]),
    );
  });

  it('detects a system font without an active compatible asset', async () => {
    const data = fixture();
    data.profiles[0]!.assets = [];

    const report = await service(data).check(now);

    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'SYSTEM_HANDWRITING_ASSET_MISSING',
          entityId: 'inter',
        }),
      ]),
    );
  });

  it('blocks when one of the canonical media is missing', async () => {
    const data = fixture();
    data.media = data.media.filter(({ code }) => code !== 'CLIENT_MEDIA');
    delete data.published.rules.mediaPrices.client_media;

    const report = await service(data).check(now);

    expect(report.ready).toBe(false);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'CANONICAL_MEDIA_INVALID',
          severity: CatalogIssueSeverity.BLOCKING,
        }),
      ]),
    );
  });

  it('reports an explicit zero saved in draft as waiting for publication', async () => {
    const data = fixture();
    delete data.published.rules.mediaPrices.client_media;
    data.draft = {
      id: 'draft',
      version: 2,
      rules: {
        ...data.published.rules,
        mediaPrices: {
          ...data.published.rules.mediaPrices,
          client_media: '0',
        },
      },
    } as never;

    const report = await service(data).check(now);

    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'MEDIA_PRICING_RULE_MISSING',
          entityId: 'client_media',
          state: 'FIXED_IN_DRAFT',
          draftValue: '0',
          repairAction: 'admin:pricing:draft',
        }),
      ]),
    );
  });

  it('distinguishes a draft-only free A4 rule from a missing price', async () => {
    const data = fixture();
    delete data.published.rules.mediaPrices.a4_sheets;
    data.draft = {
      id: 'draft',
      version: 2,
      rules: {
        ...data.published.rules,
        mediaPrices: {
          ...data.published.rules.mediaPrices,
          a4_sheets: '0',
        },
      },
    } as never;

    const report = await service(data).check(now);

    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'A4_PRICE_DRAFT_ONLY',
          entityId: 'a4_sheets',
          state: 'FIXED_IN_DRAFT',
          draftValue: '0',
          repairAction: 'admin:pricing:draft',
        }),
      ]),
    );
  });

  it('rejects an incomplete tariff drawing mapping', async () => {
    const data = fixture();
    delete data.published.rules.drawingPricePerExtraByTariffVersion[
      data.tariffs[0]!.versions[0]!.id
    ];

    const report = await service(data).check(now);

    expect(report.ready).toBe(false);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'PUBLISHED_PRICING_INVALID',
          severity: CatalogIssueSeverity.BLOCKING,
        }),
      ]),
    );
  });

  it('uses a stable fingerprint for the same issue', async () => {
    const data = fixture();
    data.tools = [];

    const first = await service(data).check(now);
    const second = await service(data).check(new Date(now.getTime() + 60_000));

    expect(
      first.issues.find(({ code }) => code === 'TOOL_MISSING')?.fingerprint,
    ).toBe(
      second.issues.find(({ code }) => code === 'TOOL_MISSING')?.fingerprint,
    );
  });

  it('keeps the store ready while a new non-canonical media waits in draft', async () => {
    const data = fixture();
    data.media.push({
      id: 'a3_sheets',
      code: 'A3_SHEETS',
      kind: 'SEPARATE_SHEETS',
      requiresMeeting: false,
      isActive: true,
      displayName: 'Листы A3',
    } as never);
    data.draft = {
      id: 'draft',
      version: 2,
      rules: {
        ...data.published.rules,
        mediaPrices: { ...data.published.rules.mediaPrices, a3_sheets: '0' },
      },
    } as never;

    const report = await service(data).check(now);

    expect(report.ready).toBe(true);
    expect(report.issues).toEqual([
      expect.objectContaining({
        code: 'MEDIA_PRICING_RULE_MISSING',
        entityId: 'a3_sheets',
        severity: CatalogIssueSeverity.WARNING,
        state: 'FIXED_IN_DRAFT',
      }),
    ]);
  });

  it('still blocks a non-canonical active media with no price anywhere', async () => {
    const data = fixture();
    data.media.push({
      id: 'a3_sheets',
      code: 'A3_SHEETS',
      kind: 'SEPARATE_SHEETS',
      requiresMeeting: false,
      isActive: true,
      displayName: 'Листы A3',
    } as never);

    const report = await service(data).check(now);

    expect(report.ready).toBe(false);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'MEDIA_PRICING_RULE_MISSING',
          entityId: 'a3_sheets',
          severity: CatalogIssueSeverity.BLOCKING,
          state: 'MISSING',
        }),
      ]),
    );
  });

  it('does not report a correct published free A4 as a problem', async () => {
    const report = await service().check(now);

    expect(
      report.issues.filter((issue) => issue.code.startsWith('A4_')),
    ).toEqual([]);
  });
});
