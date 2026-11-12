import { jest } from '@jest/globals';
import { CompilerResourcesService } from './compiler-resources.service.js';

describe('CompilerResourcesService', () => {
  it('bootstraps Inter and Montserrat once and keeps their active assets', async () => {
    const upsert = jest
      .fn()
      .mockResolvedValueOnce({ id: 'inter-id' })
      .mockResolvedValueOnce({ id: 'montserrat-id' });
    const findFirst = jest
      .fn()
      .mockResolvedValueOnce({ id: 'inter-asset' })
      .mockResolvedValueOnce({ id: 'montserrat-asset' });
    const service = new CompilerResourcesService({
      handwritingProfile: { upsert },
      handwritingAsset: { findFirst },
    } as never);

    await service.onApplicationBootstrap();

    expect(upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { systemCode: 'INTER' },
        create: expect.objectContaining({
          systemCode: 'INTER',
          name: 'Inter',
          status: 'ACTIVE',
        }),
      }),
    );
    expect(upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { systemCode: 'MONTSERRAT' },
        create: expect.objectContaining({
          systemCode: 'MONTSERRAT',
          name: 'Montserrat',
          status: 'ACTIVE',
        }),
      }),
    );
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});
