import { jest } from '@jest/globals';
import { CompilerResourcesService } from './compiler-resources.service.js';
import { loadSystemHandwritingAsset } from './handwriting/system-handwriting-assets.js';

describe('CompilerResourcesService', () => {
  it('uses different release geometry for Inter and Montserrat', () => {
    const inter = loadSystemHandwritingAsset('INTER');
    const montserrat = loadSystemHandwritingAsset('MONTSERRAT');

    expect(inter.checksum).not.toBe(montserrat.checksum);
    expect(inter.checksum).toBe(
      '61e97d6f98e4222c6b8d8e80b2b61892e96cccf52a9adf628be52d10ec1202cc',
    );
    expect(montserrat.checksum).toBe(
      '1d46c16913436bb3f52a88d4eae0717eb325e83613c58981597324bad71ed8fc',
    );
    expect(inter.asset.glyphs).toHaveLength(169);
    expect(montserrat.asset.glyphs).toHaveLength(169);
    expect(
      inter.asset.glyphs.map(({ unicodeSequence }) => unicodeSequence),
    ).toEqual(
      montserrat.asset.glyphs.map(({ unicodeSequence }) => unicodeSequence),
    );
  });

  it('bootstraps Inter and Montserrat once and keeps their active assets', async () => {
    const upsert = jest
      .fn()
      .mockResolvedValueOnce({ id: 'inter-id' })
      .mockResolvedValueOnce({ id: 'montserrat-id' });
    const findFirst = jest
      .fn()
      .mockResolvedValueOnce({
        id: 'inter-asset',
        sha256: loadSystemHandwritingAsset('INTER').checksum,
      })
      .mockResolvedValueOnce({
        id: 'montserrat-asset',
        sha256: loadSystemHandwritingAsset('MONTSERRAT').checksum,
      });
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
