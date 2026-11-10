import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZipFile } from 'yazl';
import { DocxValidatorService } from './docx-validator.service.js';
import type { InvalidDocxError } from './docx-validator.service.js';

const CONTENT_TYPES = `<?xml version="1.0"?><Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
const RELS = `<?xml version="1.0"?><Relationships><Relationship Type="officeDocument" Target="word/document.xml"/></Relationships>`;

async function writeZip(
  path: string,
  entries: Record<string, string>,
): Promise<void> {
  const zip = new ZipFile();
  for (const [name, value] of Object.entries(entries))
    zip.addBuffer(Buffer.from(value), name);
  zip.end();
  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(path);
    zip.outputStream.pipe(output).on('close', resolve).on('error', reject);
  });
}

function createService(ratio = 1_000): DocxValidatorService {
  const values: Record<string, number> = {
    DOCUMENT_MAX_ZIP_ENTRIES: 100,
    DOCUMENT_MAX_UNCOMPRESSED_BYTES: 1_000_000,
    DOCUMENT_MAX_COMPRESSION_RATIO: ratio,
  };
  return new DocxValidatorService({
    get: (name: string) => values[name],
  } as never);
}

describe('DocxValidatorService', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'docx-validator-test-'));
  });
  afterEach(async () => rm(directory, { recursive: true, force: true }));

  it('accepts a minimal valid OOXML document', async () => {
    const path = join(directory, 'valid.docx');
    await writeZip(path, {
      '[Content_Types].xml': CONTENT_TYPES,
      '_rels/.rels': RELS,
      'word/document.xml': '<w:document xmlns:w="w"><w:body/></w:document>',
    });

    await expect(createService().validateFile(path)).resolves.toEqual(
      expect.objectContaining({ entryCount: 3 }),
    );
  });

  it('rejects a ZIP without required OOXML parts', async () => {
    const path = join(directory, 'invalid.docx');
    await writeZip(path, { '[Content_Types].xml': CONTENT_TYPES });

    await expect(createService().validateFile(path)).rejects.toEqual(
      expect.objectContaining<Partial<InvalidDocxError>>({
        code: 'DOCX_REQUIRED_PART_MISSING',
      }),
    );
  });

  it('rejects XML containing a DTD', async () => {
    const path = join(directory, 'dtd.docx');
    await writeZip(path, {
      '[Content_Types].xml': CONTENT_TYPES,
      '_rels/.rels': RELS,
      'word/document.xml':
        '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><w:document/>',
    });

    await expect(createService().validateFile(path)).rejects.toEqual(
      expect.objectContaining<Partial<InvalidDocxError>>({
        code: 'DOCX_UNSAFE_XML',
      }),
    );
  });

  it('rejects path traversal entries', async () => {
    const path = join(directory, 'traversal.docx');
    await writeZip(path, {
      '[Content_Types].xml': CONTENT_TYPES,
      '_rels/.rels': RELS,
      'word/document.xml': '<w:document/>',
      'xx/evil.xml': 'unsafe',
    });
    const archive = await readFile(path);
    const safeName = Buffer.from('xx/evil.xml');
    const unsafeName = Buffer.from('../evil.xml');
    let offset = archive.indexOf(safeName);
    while (offset >= 0) {
      unsafeName.copy(archive, offset);
      offset = archive.indexOf(safeName, offset + safeName.length);
    }
    await writeFile(path, archive);

    await expect(createService().validateFile(path)).rejects.toEqual(
      expect.objectContaining<Partial<InvalidDocxError>>({
        code: 'DOCX_UNSAFE_PATH',
      }),
    );
  });

  it('rejects zip bomb-like compression ratios', async () => {
    const path = join(directory, 'compressed.docx');
    await writeZip(path, {
      '[Content_Types].xml': CONTENT_TYPES,
      '_rels/.rels': RELS,
      'word/document.xml': `<w:document>${'A'.repeat(20_000)}</w:document>`,
    });

    await expect(createService(2).validateFile(path)).rejects.toEqual(
      expect.objectContaining<Partial<InvalidDocxError>>({
        code: 'DOCX_COMPRESSION_RATIO',
      }),
    );
  });
});
