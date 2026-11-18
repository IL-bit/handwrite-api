import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { ZipFile as WriteZipFile } from 'yazl';
import type { MediaPageGeometry } from './paper-size.js';

const TWIPS_PER_MM = 56.6929133858;
const DOCUMENT_PART = 'word/document.xml';

/** sectPr children that precede `w:pgSz` in the WordprocessingML schema. */
const BEFORE_PAGE_SIZE =
  /<w:(?:headerReference|footerReference|footnotePr|endnotePr|type)\b[^>]*?(?:\/>|>[\s\S]*?<\/w:(?:headerReference|footerReference|footnotePr|endnotePr|type)>)/gu;

function twips(mm: number): number {
  return Math.round(mm * TWIPS_PER_MM);
}

/**
 * `word/document.xml` with every section set to the media page: portrait
 * `widthMm × heightMm` and, when the media ignores them, zero margins.
 * Paragraph indents are untouched. Used only to count pages for the price;
 * the compiler applies the same geometry itself.
 */
export function withPageGeometry(
  xml: string,
  geometry: MediaPageGeometry,
): string {
  const pageSize = `<w:pgSz w:w="${twips(geometry.widthMm)}" w:h="${twips(geometry.heightMm)}"/>`;
  const margins = geometry.ignoreDocumentMargins
    ? '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0" w:gutter="0"/>'
    : null;
  const rewrite = (body: string): string => {
    const existingMargins = /<w:pgMar\b[^>]*\/>/u.exec(body)?.[0] ?? '';
    let rest = body
      .replace(/<w:pgSz\b[^>]*\/>/gu, '')
      .replace(/<w:pgMar\b[^>]*\/>/gu, '');
    const inserted = pageSize + (margins ?? existingMargins);
    let insertAt = 0;
    for (const match of rest.matchAll(BEFORE_PAGE_SIZE)) {
      insertAt = (match.index ?? 0) + match[0].length;
    }
    rest = rest.slice(0, insertAt) + inserted + rest.slice(insertAt);
    return rest;
  };
  return xml.replace(
    /<w:sectPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:sectPr>)/gu,
    (_match, attributes: string, body: string | undefined) =>
      `<w:sectPr${attributes}>${rewrite(body ?? '')}</w:sectPr>`,
  );
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(
      path,
      { lazyEntries: true, autoClose: false, strictFileNames: true },
      (error, zip) => {
        if (error !== null || zip === undefined) reject(error ?? new Error());
        else resolve(zip);
      },
    );
  });
}

function readEntry(zip: ZipFile, entry: Entry): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error !== null || stream === undefined) {
        reject(error ?? new Error());
        return;
      }
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
  });
}

/**
 * Copies an already validated DOCX to `target` with the media page geometry
 * applied to `word/document.xml`; every other part is copied as is.
 */
export async function writeDocxWithPageGeometry(
  source: string,
  target: string,
  geometry: MediaPageGeometry,
): Promise<void> {
  const input = await openZip(source);
  const output = new WriteZipFile();
  const written = pipeline(
    output.outputStream,
    createWriteStream(target, { flags: 'wx' }),
  );
  try {
    await new Promise<void>((resolve, reject) => {
      input.on('error', reject);
      input.on('end', () => resolve());
      input.on('entry', (entry: Entry) => {
        void (async () => {
          if (!entry.fileName.endsWith('/')) {
            let body = await readEntry(input, entry);
            if (entry.fileName === DOCUMENT_PART) {
              body = Buffer.from(
                withPageGeometry(body.toString('utf8'), geometry),
                'utf8',
              );
            }
            output.addBuffer(body, entry.fileName);
          }
          input.readEntry();
        })().catch(reject);
      });
      input.readEntry();
    });
  } finally {
    input.close();
    output.end();
  }
  await written;
}
