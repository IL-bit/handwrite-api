import { jest } from '@jest/globals';
import { CompilerResourcesService } from './compiler-resources.service.js';
import { loadSystemHandwritingAsset } from './handwriting/system-handwriting-assets.js';

describe('CompilerResourcesService', () => {
  it('uses different release geometry for Inter and Montserrat', () => {
    const inter = loadSystemHandwritingAsset('INTER');
    const montserrat = loadSystemHandwritingAsset('MONTSERRAT');

    expect(inter.checksum).not.toBe(montserrat.checksum);
    expect(inter.checksum).toBe(
      '2ce7569e0733a9ed9c7595a117c381415cee3ccde438b932ffa732388a459853',
    );
    expect(montserrat.checksum).toBe(
      'b9017f8a0d960666fedeccc4335b8bd8d1281afe1e9272622858b00021bc9013',
    );
    expect(inter.asset.glyphs).toHaveLength(176);
    expect(montserrat.asset.glyphs).toHaveLength(176);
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
