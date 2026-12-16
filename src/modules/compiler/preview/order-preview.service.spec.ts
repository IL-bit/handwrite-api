import { jest } from '@jest/globals';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { PNG } from 'pngjs';
import {
  DEFAULT_COMPILER_CONFIGURATION,
  configurationChecksum,
  sha256,
  stableJson,
} from '../compiler-configuration.js';
import { DocumentNormalizer } from '../document/document-normalizer.js';
import {
  HandwritingEngine,
  parseHandwritingAsset,
} from '../handwriting/handwriting-engine.js';
import { createPrototypeHandwritingAsset } from '../handwriting/prototype-handwriting.asset.js';
import { PageLayoutEngine } from '../layout/page-layout.engine.js';
import { OrderPreviewService } from './order-preview.service.js';

// a whole page is drawn pixel by pixel, which is slow inside the test sandbox
jest.setTimeout(60_000);

const TEXT =
  'Привет! Это проверка предпросмотра: один и тот же файл ложится на выбранный лист. ';

function documentXml(widthTwips = 11906, heightTwips = 16838): string {
  const paragraph = `<w:p><w:r><w:t xml:space="preserve">${TEXT.repeat(3)}</w:t></w:r></w:p>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${paragraph.repeat(4)}
<w:sectPr><w:pgSz w:w="${widthTwips}" w:h="${heightTwips}"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701"/></w:sectPr>
</w:body></w:document>`;
}

interface Profile {
  id: string;
  name: string;
  status: 'ACTIVE' | 'DRAFT' | 'INACTIVE';
}

/** An order with an analysed DOCX; only ACTIVE handwritings have letters. */
function preview(options: {
  media: { code: string; metadata: unknown };
  profile: Profile | null;
  xml?: string;
}) {
  const data = parseHandwritingAsset(createPrototypeHandwritingAsset());
  const asset = (profile: { id: string; name: string }) => ({
    id: `asset-${profile.id}`,
    version: 1,
    sha256: sha256(stableJson(data)),
    data,
    profile,
  });
  const prisma = {
    order: {
      findUnique: () =>
        Promise.resolve({
          id: 'order-1',
          version: 1,
          mediaType: 'SEPARATE_SHEETS',
          handwritingProfileId: options.profile?.id ?? null,
          handwritingProfile: options.profile,
          selectedMediaType: options.media,
        }),
    },
    orderFile: {
      findFirst: () =>
        Promise.resolve({
          id: 'file-1',
          sha256: 'a'.repeat(64),
          storageKey: 'key',
        }),
    },
    documentAnalysis: {
      findFirst: () =>
        Promise.resolve({
          id: 'analysis-1',
          version: 1,
          pageCount: 1,
          paperSizes: [],
          rendererName: 'test',
          rendererVersion: '1',
        }),
    },
    handwritingAsset: {
      findFirst: (args: { where: { profile: { id?: string } } }) => {
        if (args.where.profile.id === undefined) {
          return Promise.resolve(asset({ id: 'hw-inter', name: 'Inter' }));
        }
        return Promise.resolve(
          options.profile?.status === 'ACTIVE' ? asset(options.profile) : null,
        );
      },
    },
    compilerConfigurationVersion: {
      findFirst: () =>
        Promise.resolve({
          id: 'config-1',
          version: 1,
          configuration: DEFAULT_COMPILER_CONFIGURATION,
          checksum: configurationChecksum(DEFAULT_COMPILER_CONFIGURATION),
        }),
    },
    plotterProfile: { findMany: () => Promise.resolve([]) },
  };
  const xml = options.xml ?? documentXml();
  const service = new OrderPreviewService(
    prisma as never,
    {
      openReadStream: () => Promise.resolve(Readable.from([Buffer.from('x')])),
    } as never,
    {
      validateFile: () =>
        Promise.resolve({
          parts: new Map([['word/document.xml', Buffer.from(xml)]]),
          entryCount: 3,
          uncompressedBytes: xml.length,
        }),
    } as never,
    new DocumentNormalizer(),
    new PageLayoutEngine(),
    new HandwritingEngine(),
    { get: () => tmpdir() } as never,
    { warn: (facts: unknown) => console.error(facts) } as never,
  );
  return service.renderFirstPage('order-1');
}

const A4 = { code: 'A4_SHEETS', metadata: { format: 'A4' } };
const A5 = { code: 'A5_NOTEBOOK', metadata: { format: 'A5' } };
const mine: Profile = { id: 'hw-mine', name: 'Мой почерк', status: 'ACTIVE' };

/** height / width of the picture. */
function aspect(png: Buffer): number {
  const image = PNG.sync.read(png);
  return image.height / image.width;
}

describe('OrderPreviewService', () => {
  it('draws the work on the sheet of the chosen media with the chosen hand', async () => {
    const a4 = await preview({ media: A4, profile: mine });
    const a5 = await preview({ media: A5, profile: mine });

    expect(a4).toMatchObject({
      handwritingName: 'Мой почерк',
      defaultHandwriting: false,
      pageFormat: 'A4',
    });
    expect(aspect(a4!.png)).toBeCloseTo(297 / 210, 2);
    expect(a5).toMatchObject({
      handwritingName: 'Мой почерк',
      defaultHandwriting: false,
    });
    expect(a5?.pageFormat).toMatch(/^A5, в клетку .*135 × 190 мм/u);
    expect(aspect(a5!.png)).toBeCloseTo(190 / 135, 2);
    // the same text takes more of the smaller sheets
    expect(a5!.pageCount).toBeGreaterThan(a4!.pageCount);
  });

  it('names an A3 sheet of the document', async () => {
    const a3 = await preview({
      media: A4,
      profile: mine,
      xml: documentXml(16838, 23811),
    });
    expect(a3?.pageFormat).toBe('A3');
  });

  it('shows a catalog hand while the own one is being prepared', async () => {
    expect(
      await preview({ media: A5, profile: { ...mine, status: 'DRAFT' } }),
    ).toMatchObject({ handwritingName: 'Inter', defaultHandwriting: true });
    // a switched off handwriting is not replaced silently
    expect(
      await preview({ media: A5, profile: { ...mine, status: 'INACTIVE' } }),
    ).toBeNull();
  });
});
