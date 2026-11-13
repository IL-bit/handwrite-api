import { CatalogIssueSeverity } from '../../generated/prisma/enums.js';
import { jest } from '@jest/globals';
import { CatalogReadinessService } from './catalog-readiness.service.js';
import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import { createSystemHandwritingAsset } from '../compiler/handwriting/prototype-handwriting.asset.js';

const now = new Date('2026-11-12T12:00:00.000Z');

function fixture() {
  const tariffVersion = {
    id: 'tariff-version',
    validFrom: new Date('2026-01-01T00:00:00.000Z'),
    validTo: null,
  };
  const profiles = [
    {
      id: 'inter',
      systemCode: 'INTER',
      status: 'ACTIVE',
      formatVersion: 1,
      assets: [
        {
          schemaVersion: 1,
          sha256: sha256(stableJson(createSystemHandwritingAsset('INTER'))),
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
          sha256: sha256(
            stableJson(createSystemHandwritingAsset('MONTSERRAT')),
          ),
        },
      ],
    },
  ];
  const tool = { id: 'tool', isActive: true, displayName: 'Синяя ручка' };
  const media = [
    {
      id: 'sheets',
      code: 'SEPARATE_SHEETS',
      isActive: true,
      displayName: 'Листы',
    },
    {
      id: 'notebook',
      code: 'CLIENT_NOTEBOOK',
      isActive: true,
      displayName: 'Тетрадь',
    },
  ];
  const toolRules = Object.fromEntries(
    ['MAIN_TEXT', 'HEADINGS', 'LABELS', 'EMPHASIS', 'DRAWINGS'].map(
      (category) => [`tool:${category}`, '0'],
    ),
  );
  const rules = {
    schemaVersion: 1,
    quoteValidityMinutes: 60,
    tariffPricesByVersion: { 'tariff-version': '15' },
    drawingPricesByTypeAndComplexity: Object.fromEntries(
      ['SKETCH', 'DRAWING'].flatMap((type) =>
        ['SIMPLE', 'MEDIUM', 'COMPLEX'].map((complexity) => [
          `${type}:${complexity}`,
          '0',
        ]),
      ),
    ),
    toolChargesByToolAndCategory: toolRules,
    mediaPrices: { sheets: '0', notebook: '10' },
    handwritingCoefficients: {
      inter: '1',
      montserrat: '1',
      CUSTOM_DEFAULT: '1',
    },
    customHandwritingSetupPrices: { CUSTOM_DEFAULT: '0' },
    roundingPolicy: { mode: 'HALF_UP', scale: 2 },
  };
  return {
    published: { id: 'pricing', version: 1, rules },
    draft: null,
    tariffs: [
      {
        id: 'tariff',
        code: 'BASIC',
        isActive: true,
        versions: [tariffVersion],
      },
    ],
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
          repairAction: 'admin:pricing:draft',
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

  it('keeps missing optional notebook as a warning when sheets are available', async () => {
    const data = fixture();
    data.media = data.media.filter(({ code }) => code !== 'CLIENT_NOTEBOOK');
    delete data.published.rules.mediaPrices.notebook;

    const report = await service(data).check(now);

    expect(report.ready).toBe(true);
    expect(report.issues).toEqual([
      expect.objectContaining({
        code: 'OPTIONAL_NOTEBOOK_MISSING',
        severity: CatalogIssueSeverity.WARNING,
      }),
    ]);
  });

  it('reports an explicit zero saved in draft as waiting for publication', async () => {
    const data = fixture();
    delete data.published.rules.mediaPrices.notebook;
    data.draft = {
      id: 'draft',
      version: 2,
      rules: {
        ...data.published.rules,
        mediaPrices: { ...data.published.rules.mediaPrices, notebook: '0' },
      },
    } as never;

    const report = await service(data).check(now);

    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'MEDIA_PRICING_RULE_MISSING',
          entityId: 'notebook',
          state: 'FIXED_IN_DRAFT',
          draftValue: '0',
          repairAction: 'admin:pricing:draft',
        }),
      ]),
    );
  });

  it('does not block a standard order for a missing optional drawing rule', async () => {
    const data = fixture();
    delete data.published.rules.drawingPricesByTypeAndComplexity[
      'DRAWING:COMPLEX'
    ];

    const report = await service(data).check(now);

    expect(report.ready).toBe(true);
    expect(report.issues).toEqual([
      expect.objectContaining({
        code: 'DRAWING_PRICING_RULE_MISSING',
        severity: CatalogIssueSeverity.WARNING,
        scope: 'DRAWING_ORDER',
      }),
    ]);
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
});
