import { jest } from '@jest/globals';
import { PricingApplicationService } from './pricing-application.service.js';

describe('PricingApplicationService', () => {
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
