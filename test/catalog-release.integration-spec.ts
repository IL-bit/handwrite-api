import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '../src/database/prisma.service.js';
import { PricingConfigurationStatus } from '../src/generated/prisma/enums.js';
import { CatalogOperationsModule } from '../src/operations/catalog-operations.module.js';
import { CatalogBootstrapService } from '../src/modules/catalog/catalog-bootstrap.service.js';
import { CatalogReadinessService } from '../src/modules/catalog/catalog-readiness.service.js';
import { checksum } from '../src/modules/pricing/pricing-rules.js';
import { ConfigService } from '@nestjs/config';

describe('canonical catalog release (integration)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let release: CatalogBootstrapService;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      // The same DI graph the Railway Pre-Deploy commands use.
      imports: [CatalogOperationsModule],
    }).compile();
    prisma = module.get(PrismaService);
    release = module.get(CatalogBootstrapService);
  });

  afterAll(async () => {
    await module?.close();
  });

  it('publishes A4 as an explicit zero-priced rule without a manual draft', async () => {
    const adminTelegramId = BigInt(process.env.TELEGRAM_ADMIN_ID!);
    const preview = await release.preview();
    if (preview.state === 'DRIFTED') {
      const admin = await prisma.user.findUniqueOrThrow({
        where: { telegramId: adminTelegramId },
      });
      await release.repair(admin);
    } else {
      await release.reconcile(adminTelegramId);
    }

    const a4 = await prisma.mediaType.findUniqueOrThrow({
      where: { code: 'A4_SHEETS' },
    });
    const published = await prisma.pricingConfigurationVersion.findFirstOrThrow(
      {
        where: { status: PricingConfigurationStatus.PUBLISHED },
        orderBy: { version: 'desc' },
      },
    );
    const rules = published.rules as Record<string, Record<string, string>>;

    expect(a4).toMatchObject({
      displayName: 'Листы A4',
      kind: 'SEPARATE_SHEETS',
      requiresMeeting: false,
      isActive: true,
    });
    expect(rules.mediaPrices?.[a4.id]).toBe('0');
    await expect(release.verify()).resolves.toBeUndefined();
  });

  it('detects marker drift, repairs A4 and is idempotent', async () => {
    const adminTelegramId = BigInt(process.env.TELEGRAM_ADMIN_ID!);
    const admin = await prisma.user.findUniqueOrThrow({
      where: { telegramId: adminTelegramId },
    });
    await prisma.mediaType.update({
      where: { code: 'A4_SHEETS' },
      data: { isActive: false },
    });

    await expect(release.reconcile(adminTelegramId)).rejects.toThrow(
      'CATALOG_RELEASE_DRIFTED',
    );
    await expect(release.verify()).rejects.toThrow(
      'CATALOG_VERIFY_A4_INACTIVE',
    );
    await expect(release.repair(admin)).resolves.toMatchObject({
      changed: true,
      state: 'HEALTHY',
    });
    await expect(release.repair(admin)).resolves.toMatchObject({
      changed: false,
      state: 'HEALTHY',
    });
  });

  async function publishDriftedRules(
    mutate: (rules: Record<string, Record<string, string>>) => void,
  ) {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { telegramId: BigInt(process.env.TELEGRAM_ADMIN_ID!) },
    });
    return prisma.$transaction(async (transaction) => {
      const current =
        await transaction.pricingConfigurationVersion.findFirstOrThrow({
          where: { status: PricingConfigurationStatus.PUBLISHED },
          orderBy: { version: 'desc' },
        });
      const rules = structuredClone(current.rules) as Record<
        string,
        Record<string, string>
      >;
      mutate(rules);
      const highest = await transaction.pricingConfigurationVersion.aggregate({
        _max: { version: true },
      });
      await transaction.pricingConfigurationVersion.update({
        where: { id: current.id },
        data: { status: PricingConfigurationStatus.RETIRED },
      });
      return transaction.pricingConfigurationVersion.create({
        data: {
          version: (highest._max.version ?? 0) + 1,
          status: PricingConfigurationStatus.PUBLISHED,
          rules,
          checksum: checksum(rules),
          createdByUserId: admin.id,
          publishedByUserId: admin.id,
          publishedAt: new Date(),
        },
      });
    });
  }

  function readiness() {
    return new CatalogReadinessService(prisma, module.get(ConfigService));
  }

  it('repairs a non-zero published A4 price with a new version and keeps history', async () => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { telegramId: BigInt(process.env.TELEGRAM_ADMIN_ID!) },
    });
    const a4 = await prisma.mediaType.findUniqueOrThrow({
      where: { code: 'A4_SHEETS' },
    });
    const drifted = await publishDriftedRules((rules) => {
      rules.mediaPrices![a4.id] = '5';
    });

    await expect(release.verify()).rejects.toThrow(
      'CATALOG_VERIFY_A4_PRICE_NOT_ZERO',
    );
    const report = await readiness().check();
    expect(report.issues.map(({ code }) => code)).toContain('A4_PRICE_INVALID');

    const repaired = await release.repair(admin);
    expect(repaired).toMatchObject({ changed: true, pricingPublished: true });
    expect(repaired.pricingVersion).toBeGreaterThan(drifted.version);
    const published = await prisma.pricingConfigurationVersion.findFirstOrThrow(
      { where: { status: PricingConfigurationStatus.PUBLISHED } },
    );
    expect(
      (published.rules as Record<string, Record<string, string>>).mediaPrices?.[
        a4.id
      ],
    ).toBe('0');
    const history = await prisma.pricingConfigurationVersion.findUniqueOrThrow({
      where: { id: drifted.id },
    });
    expect(history.status).toBe(PricingConfigurationStatus.RETIRED);
    expect(
      (history.rules as Record<string, Record<string, string>>).mediaPrices?.[
        a4.id
      ],
    ).toBe('5');
    await expect(release.repair(admin)).resolves.toMatchObject({
      changed: false,
      pricingVersion: repaired.pricingVersion,
    });
  });

  it('distinguishes a draft-only free A4 and preserves the draft snapshot on repair', async () => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { telegramId: BigInt(process.env.TELEGRAM_ADMIN_ID!) },
    });
    const a4 = await prisma.mediaType.findUniqueOrThrow({
      where: { code: 'A4_SHEETS' },
    });
    const published = await publishDriftedRules((rules) => {
      delete rules.mediaPrices![a4.id];
    });
    const highest = await prisma.pricingConfigurationVersion.aggregate({
      _max: { version: true },
    });
    const draftRules = structuredClone(published.rules) as Record<
      string,
      Record<string, string>
    >;
    draftRules.mediaPrices![a4.id] = '0';
    const draft = await prisma.pricingConfigurationVersion.create({
      data: {
        version: (highest._max.version ?? 0) + 1,
        rules: draftRules,
        checksum: checksum(draftRules),
        createdByUserId: admin.id,
      },
    });

    const report = await readiness().check();
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'A4_PRICE_DRAFT_ONLY',
          state: 'FIXED_IN_DRAFT',
          repairAction: 'admin:pricing:draft',
        }),
      ]),
    );
    await expect(release.verify()).rejects.toThrow(
      'CATALOG_VERIFY_A4_PRICE_MISSING',
    );
    await expect(release.preview()).resolves.toMatchObject({
      state: 'DRIFTED',
      draftVersion: draft.version,
      retiresDraft: true,
    });

    await release.repair(admin);

    await expect(release.verify()).resolves.toBeUndefined();
    const audit = await prisma.adminAuditEvent.findFirstOrThrow({
      where: { action: 'CATALOG_RELEASE_DRAFT_SUPERSEDED', entityId: draft.id },
    });
    expect(
      (audit.metadata as { rules: Record<string, Record<string, string>> })
        .rules.mediaPrices?.[a4.id],
    ).toBe('0');
    await expect(
      prisma.pricingConfigurationVersion.count({
        where: { status: PricingConfigurationStatus.DRAFT },
      }),
    ).resolves.toBe(0);
    const after = await readiness().check();
    expect(after.issues.filter(({ code }) => code.startsWith('A4_'))).toEqual(
      [],
    );
  });
});
