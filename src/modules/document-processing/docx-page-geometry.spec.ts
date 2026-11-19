import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yauzl from 'yauzl';
import { ZipFile } from 'yazl';
import {
  withPageGeometry,
  writeDocxWithPageGeometry,
} from './docx-page-geometry.js';
import {
  MEDIA_PAGE_GEOMETRY,
  mediaFormatOf,
  pageCountForMedia,
  pageGeometryForMedia,
} from './paper-size.js';

const A5 = MEDIA_PAGE_GEOMETRY.A5!;

const body = (sectPr: string) =>
  `<w:document xmlns:w="w"><w:body><w:p><w:pPr><w:ind w:left="567"/></w:pPr></w:p>${sectPr}</w:body></w:document>`;

describe('withPageGeometry', () => {
  it('sets the A5 area and zero margins, keeping indents', () => {
    const xml = withPageGeometry(
      body(
        '<w:sectPr w:rsidR="1"><w:headerReference w:type="default" r:id="r1"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:header="709" w:footer="709" w:gutter="0"/><w:cols w:space="708"/></w:sectPr>',
      ),
      A5,
    );

    expect(xml).toContain(
      '<w:sectPr w:rsidR="1"><w:headerReference w:type="default" r:id="r1"/><w:pgSz w:w="7654" w:h="10772"/><w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0" w:gutter="0"/><w:cols w:space="708"/></w:sectPr>',
    );
    expect(xml).toContain('<w:ind w:left="567"/>');
    expect(xml).not.toContain('landscape');
  });

  it('adds size and margins to a section without them', () => {
    expect(withPageGeometry(body('<w:sectPr/>'), A5)).toContain(
      '<w:sectPr><w:pgSz w:w="7654" w:h="10772"/><w:pgMar w:top="0"',
    );
    expect(
      withPageGeometry(body('<w:sectPr><w:cols/></w:sectPr>'), A5),
    ).toContain('<w:sectPr><w:pgSz w:w="7654" w:h="10772"/><w:pgMar');
  });
});

function readZip(path: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error !== null || zip === undefined)
        return reject(error ?? new Error('zip'));
      const parts = new Map<string, string>();
      zip.on('entry', (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError !== null || stream === undefined)
            return reject(streamError ?? new Error('entry'));
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => {
            parts.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
            zip.readEntry();
          });
        });
      });
      zip.on('end', () => resolve(parts));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

describe('writeDocxWithPageGeometry', () => {
  it('rewrites only word/document.xml', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'docx-geometry-'));
    try {
      const source = join(directory, 'source.docx');
      const target = join(directory, 'target.docx');
      const zip = new ZipFile();
      zip.addBuffer(Buffer.from('<Types/>'), '[Content_Types].xml');
      zip.addBuffer(
        Buffer.from(
          body('<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>'),
        ),
        'word/document.xml',
      );
      zip.addBuffer(Buffer.from('<w:styles/>'), 'word/styles.xml');
      zip.end();
      const chunks: Buffer[] = [];
      for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
      await writeFile(source, Buffer.concat(chunks));

      await writeDocxWithPageGeometry(source, target, A5);

      const parts = await readZip(target);
      expect([...parts.keys()].sort()).toEqual([
        '[Content_Types].xml',
        'word/document.xml',
        'word/styles.xml',
      ]);
      expect(parts.get('word/document.xml')).toContain('w:w="7654"');
      expect(parts.get('word/styles.xml')).toBe('<w:styles/>');
      expect((await readFile(source)).length).toBeGreaterThan(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('media formats', () => {
  it('reads the format from catalog metadata', () => {
    expect(mediaFormatOf({ format: 'A5', sheets: 48 })).toBe('A5');
    expect(mediaFormatOf({ format: 'A4' })).toBe('A4');
    expect(mediaFormatOf({ providedByClient: true })).toBe('A4');
    expect(mediaFormatOf(null)).toBe('A4');
    expect(pageGeometryForMedia({ format: 'A5' })).toEqual({
      widthMm: 135,
      heightMm: 190,
      ignoreDocumentMargins: true,
      grid: {
        lineHeightMm: 10,
        paragraphSpacingMm: 5,
        xHeightMm: 5,
        maxAscentMm: 10,
      },
    });
    expect(pageGeometryForMedia({ format: 'A4' })).toBeNull();
  });

  it('counts A5 orders by the A5 layout', () => {
    const analysis = { pageCount: 4, a5PageCount: 9 };
    expect(pageCountForMedia(analysis, { format: 'A5' })).toBe(9);
    expect(pageCountForMedia(analysis, { format: 'A4' })).toBe(4);
    // analyses made before the A5 count existed
    expect(
      pageCountForMedia({ pageCount: 4, a5PageCount: null }, { format: 'A5' }),
    ).toBe(4);
    expect(
      pageCountForMedia({ pageCount: null, a5PageCount: 9 }, { format: 'A5' }),
    ).toBeNull();
  });
});
