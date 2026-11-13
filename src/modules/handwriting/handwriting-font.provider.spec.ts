import { jest } from '@jest/globals';
import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import { HandwritingFontProvider } from './handwriting-font.provider.js';

const asset = {
  schemaVersion: 1,
  unitsPerEm: 1000,
  ascent: 850,
  descent: 150,
  defaultAdvance: 650,
  glyphs: [
    {
      unicodeSequence: 'А',
      advanceWidth: 650,
      boundingBox: { minX: 100, minY: 100, maxX: 600, maxY: 900 },
      variants: [
        {
          id: 'default',
          strokes: [
            {
              closed: false,
              points: [
                { x: 100, y: 900 },
                { x: 350, y: 100 },
              ],
            },
          ],
        },
      ],
    },
  ],
} as const;

describe('HandwritingFontProvider', () => {
  it('returns a parsed active version with a verified checksum', async () => {
    const findFirst = jest.fn().mockResolvedValue({
      id: 'asset-a',
      profileId: 'profile-a',
      version: 3,
      sha256: sha256(stableJson(asset)),
      data: asset,
    });
    const provider = new HandwritingFontProvider({
      handwritingAsset: { findFirst },
    } as never);

    await expect(provider.getActive('profile-a')).resolves.toMatchObject({
      id: 'asset-a',
      profileId: 'profile-a',
      version: 3,
      asset,
    });
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        profileId: 'profile-a',
        status: 'ACTIVE',
        profile: { status: 'ACTIVE' },
      },
      orderBy: { version: 'desc' },
    });
  });

  it('rejects a modified asset', async () => {
    const provider = new HandwritingFontProvider({
      handwritingAsset: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'asset-a',
          profileId: 'profile-a',
          version: 1,
          sha256: '0'.repeat(64),
          data: asset,
        }),
      },
    } as never);

    await expect(provider.getActive('profile-a')).rejects.toThrow(
      'Handwriting asset checksum mismatch',
    );
  });
});
