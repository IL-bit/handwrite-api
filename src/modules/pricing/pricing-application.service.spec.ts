import { jest } from '@jest/globals';
import { CATALOG_BOOTSTRAP_MANIFEST } from '../catalog/catalog-bootstrap.manifest.js';
import { CUSTOM_HANDWRITING_PRICING_KEY } from '../catalog/system-handwriting.js';
import { PricingApplicationService } from './pricing-application.service.js';
import { PricingService } from './pricing.service.js';

/** jest.fn whose result is always a promise, mirroring async service APIs. */
function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

/** Published rules exactly as the free-A4 catalog release builds them. */
function freeA4ReleaseRules() {
  const basic = CATALOG_BOOTSTRAP_MANIFEST.tariffs[0];
  const a4 = CATALOG_BOOTSTRAP_MANIFEST.media.find(
    (media) => media.code === 'A4_SHEETS',
  );
  return {
    schemaVersion: 3,
    quoteValidityMinutes:
      CATALOG_BOOTSTRAP_MANIFEST.defaultQuoteValidityMinutes,
    tariffPricesByVersion: { 'tv-basic': basic.pricePerPageKgs },
    drawingPricePerExtraByTariffVersion: {
      'tv-basic': basic.drawingPricePerExtraKgs,
    },
    toolChargesByToolAndCategory: { 'tool-blue:MAIN_TEXT': '0' },
    mediaPrices: { 'media-a4': a4?.priceKgs },
    handwritingCoefficients: {
      'hw-inter':
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.systemCoefficient,
    },
    customHandwritingSetupPrices: { [CUSTOM_HANDWRITING_PRICING_KEY]: '0' },
    urgencyCoefficients: CATALOG_BOOTSTRAP_MANIFEST.urgencyCoefficients,
    minimumOrderKgs: CATALOG_BOOTSTRAP_MANIFEST.minimumOrderKgs,
    roundingPolicy: CATALOG_BOOTSTRAP_MANIFEST.defaultRoundingPolicy,
  };
}

function freeA4Order(now: Date) {
  const deadline = new Date(now.getTime() + 24 * 3_600_000);
  return {
    id: 'order-1',
    userId: 'user-id',
    status: 'CONFIGURING',
    version: 4,
    a3RiskAcceptedAnalysisId: null,
    urgency: 'STANDARD',
    requestedDeadline: deadline,
    tariffVersion: {
      id: 'tv-basic',
      displayName: 'Базовый',
      validFrom: new Date(now.getTime() - 3_600_000),
      validTo: null,
      includedDrawingType: null,
      includedDrawingCount: 0,
      tariff: { isActive: true },
    },
    handwritingProfile: {
      id: 'hw-inter',
      name: 'Inter',
      type: 'PRESET',
      ownerId: null,
      status: 'ACTIVE',
      preparation: null,
      assets: [{ id: 'asset-1' }],
    },
    selectedMediaType: {
      id: 'media-a4',
      isActive: true,
      kind: 'SEPARATE_SHEETS',
      displayName: 'Листы A4',
    },
    capacityReservations: [
      {
        id: 'reservation-1',
        urgency: 'STANDARD',
        requestedDeadline: deadline,
        expiresAt: new Date(now.getTime() + 3_600_000),
        expectedCompletion: new Date(now.getTime() + 7_200_000),
        estimatorVersion: 'database-capacity-v1',
      },
    ],
    files: [
      {
        analyses: [
          {
            id: 'analysis-1',
            version: 1,
            pageCount: 2,
            warnings: [],
            paperSizes: [{ name: 'A4' }],
            contentSummary: {
              contentCategories: ['MAIN_TEXT'],
              embeddedImages: 0,
            },
            toolSelections: [
              {
                category: 'MAIN_TEXT',
                toolId: 'tool-blue',
                tool: { isActive: true, displayName: 'Синяя ручка' },
              },
            ],
            drawingAssessments: [],
          },
        ],
      },
    ],
  };
}

function quotePrisma(now: Date, transactionFailures: Error[] = []) {
  const create = asyncFn((args: { data: Record<string, unknown> }) => ({
    id: 'quote-1',
    ...args.data,
  }));
  const transaction = {
    order: { findFirst: asyncFn(() => ({ id: 'order-1' })) },
    priceQuote: {
      findFirst: asyncFn(() => null),
      updateMany: asyncFn(() => ({ count: 0 })),
      create,
    },
    orderEvent: { create: asyncFn(() => ({})) },
  };
  const failures = [...transactionFailures];
  const $transaction = asyncFn(
    (callback: (tx: typeof transaction) => Promise<unknown>) => {
      const failure = failures.shift();
      if (failure !== undefined) throw failure;
      return callback(transaction);
    },
  );
  return {
    prisma: {
      order: {
        findUnique: asyncFn(() => freeA4Order(now)),
        count: asyncFn(() => 0),
      },
      pricingConfigurationVersion: {
        findFirst: asyncFn(() => ({
          id: 'pricing-1',
          version: 3,
          rules: freeA4ReleaseRules(),
        })),
      },
      invoice: { findMany: asyncFn(() => []) },
      $transaction,
    },
    create,
    $transaction,
  };
}

describe('PricingApplicationService', () => {
  it('quotes a standard order on the free A4 release without EXPRESS', async () => {
    const now = new Date();
    const { prisma, create } = quotePrisma(now);
    const service = new PricingApplicationService(
      prisma as never,
      new PricingService(),
      { forProfile: () => Promise.resolve(undefined) } as never,
    );

    const quote = (await service.createQuote(
      { id: 'user-id' } as never,
      'order-1',
      now,
    )) as unknown as {
      totalKgs: { toString(): string };
      breakdown: {
        lineItems: { kind: string; amountAfterKgs: string }[];
      };
    };

    expect(create).toHaveBeenCalledTimes(1);
    // Two BASIC pages cost 36 KGS, so the approved minimum applies.
    expect(Number(quote.totalKgs.toString())).toBe(150);
    expect(quote.breakdown.lineItems).toContainEqual(
      expect.objectContaining({
        kind: 'MINIMUM_ORDER_ADJUSTMENT',
        amountAfterKgs: '114.00',
      }),
    );
    expect(
      quote.breakdown.lineItems.find((item) => item.kind === 'MEDIA'),
    ).toMatchObject({ amountAfterKgs: '0.00' });
  });

  it('retries a transient serialization conflict instead of failing', async () => {
    const now = new Date();
    const { prisma, create, $transaction } = quotePrisma(now, [
      Object.assign(new Error('write conflict'), { code: 'P2034' }),
    ]);
    const service = new PricingApplicationService(
      prisma as never,
      new PricingService(),
      { forProfile: () => Promise.resolve(undefined) } as never,
    );

    await service.createQuote({ id: 'user-id' } as never, 'order-1', now);

    expect($transaction).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('reports missing EXPRESS pricing as a machine code', async () => {
    const now = new Date();
    const { prisma } = quotePrisma(now);
    prisma.order.findUnique.mockResolvedValue({
      ...freeA4Order(now),
      urgency: 'EXPRESS',
      capacityReservations: [
        {
          ...freeA4Order(now).capacityReservations[0],
          urgency: 'EXPRESS',
        },
      ],
    } as never);
    const service = new PricingApplicationService(
      prisma as never,
      new PricingService(),
      { forProfile: () => Promise.resolve(undefined) } as never,
    );

    await expect(
      service.createQuote({ id: 'user-id' } as never, 'order-1', now),
    ).rejects.toThrow('EXPRESS_PRICING_UNAVAILABLE');
  });

  describe('custom handwriting setup before generation', () => {
    function customOrder(
      now: Date,
      preparation: { status: string; paidAt: Date | null },
      urgency: 'STANDARD' | 'EXPRESS' = 'STANDARD',
    ) {
      const order = freeA4Order(now);
      return {
        ...order,
        urgency,
        capacityReservations: [{ ...order.capacityReservations[0], urgency }],
        handwritingProfile: {
          id: 'custom-1',
          name: 'Мой почерк',
          type: 'CUSTOM',
          ownerId: 'user-id',
          status: 'DRAFT',
          preparation: { ...preparation, sourceFiles: [{ id: 'pdf-1' }] },
          assets: [],
        },
      };
    }

    function customService(now: Date, order: unknown) {
      const { prisma, create } = quotePrisma(now);
      prisma.order.findUnique.mockResolvedValue(order as never);
      const rules = freeA4ReleaseRules();
      prisma.pricingConfigurationVersion.findFirst.mockResolvedValue({
        id: 'pricing-1',
        version: 3,
        rules: {
          ...rules,
          handwritingCoefficients: {
            ...rules.handwritingCoefficients,
            [CUSTOM_HANDWRITING_PRICING_KEY]: '1',
          },
          customHandwritingSetupPrices: {
            [CUSTOM_HANDWRITING_PRICING_KEY]: '1500',
          },
        },
      } as never);
      return {
        service: new PricingApplicationService(
          prisma as never,
          new PricingService(),
          { forProfile: () => Promise.resolve(undefined) } as never,
        ),
        create,
        invoiceLookup: prisma.invoice.findMany,
      };
    }

    type Quote = {
      breakdown: { lineItems: { kind: string; ruleCode: string }[] };
    };

    it('prices an order whose font awaits the setup payment, with the setup line', async () => {
      const now = new Date();
      const { service } = customService(
        now,
        customOrder(now, { status: 'AWAITING_PAYMENT', paidAt: null }),
      );

      const quote = (await service.createQuote(
        { id: 'user-id' } as never,
        'order-1',
        now,
      )) as unknown as Quote;

      expect(quote.breakdown.lineItems).toContainEqual(
        expect.objectContaining({
          kind: 'HANDWRITING_SETUP',
          ruleCode: 'handwriting-setup:custom-1',
        }),
      );
    });

    it('does not charge the setup again once preparation.paidAt is set', async () => {
      const now = new Date();
      const { service, invoiceLookup } = customService(
        now,
        customOrder(now, { status: 'PENDING', paidAt: new Date() }),
      );

      const quote = (await service.createQuote(
        { id: 'user-id' } as never,
        'order-1',
        now,
      )) as unknown as Quote;

      expect(
        quote.breakdown.lineItems.some(
          (item) => item.kind === 'HANDWRITING_SETUP',
        ),
      ).toBe(false);
      expect(invoiceLookup).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            priceSnapshot: expect.anything(),
          }),
        }),
      );
    });

    it('refuses a font whose template has not passed the precheck yet', async () => {
      const now = new Date();
      for (const status of ['AWAITING_UPLOAD', 'PRECHECKING', 'PENDING']) {
        const { service } = customService(
          now,
          customOrder(now, { status, paidAt: null }),
        );
        await expect(
          service.createQuote({ id: 'user-id' } as never, 'order-1', now),
        ).rejects.toThrow('ORDER_HANDWRITING_UNAVAILABLE');
      }
    });

    it('keeps EXPRESS forbidden for a font that is not ready', async () => {
      const now = new Date();
      const { service } = customService(
        now,
        customOrder(
          now,
          { status: 'AWAITING_PAYMENT', paidAt: null },
          'EXPRESS',
        ),
      );

      await expect(
        service.createQuote({ id: 'user-id' } as never, 'order-1', now),
      ).rejects.toThrow('Express requires a ready handwriting asset');
    });
  });

  it('recognizes a paid setup only for the same custom handwriting profile', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        priceSnapshot: {
          inputs: { handwritingProfileId: 'profile-id' },
          breakdown: {
            lineItems: [
              {
                kind: 'HANDWRITING_SETUP',
                ruleCode: 'handwriting-setup:profile-id',
              },
            ],
          },
        },
      },
    ]);
    const service = new PricingApplicationService(
      { invoice: { findMany } } as never,
      {} as never,
      { forProfile: () => Promise.resolve(undefined) } as never,
    );
    const lookup = service as unknown as {
      hasPaidCustomHandwritingSetup(
        userId: string,
        profileId: string,
      ): Promise<boolean>;
    };

    await expect(
      lookup.hasPaidCustomHandwritingSetup('user-id', 'profile-id'),
    ).resolves.toBe(true);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        status: 'PAID',
        order: { userId: 'user-id' },
        priceSnapshot: {
          path: ['inputs', 'handwritingProfileId'],
          equals: 'profile-id',
        },
      },
      select: { priceSnapshot: true },
    });
  });

  it('does not treat an invoice without the setup line as paid setup', async () => {
    const service = new PricingApplicationService(
      {
        invoice: {
          findMany: jest.fn().mockResolvedValue([
            {
              priceSnapshot: {
                breakdown: {
                  lineItems: [{ kind: 'MEDIA', ruleCode: 'media:one' }],
                },
              },
            },
          ]),
        },
      } as never,
      {} as never,
      { forProfile: () => Promise.resolve(undefined) } as never,
    );
    const lookup = service as unknown as {
      hasPaidCustomHandwritingSetup(
        userId: string,
        profileId: string,
      ): Promise<boolean>;
    };

    await expect(
      lookup.hasPaidCustomHandwritingSetup('user-id', 'profile-id'),
    ).resolves.toBe(false);
  });
});
