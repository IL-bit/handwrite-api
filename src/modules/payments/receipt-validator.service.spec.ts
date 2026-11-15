import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import {
  RECEIPT_ACTIVE_CONTENT,
  RECEIPT_NOT_PDF,
  RECEIPT_TOO_LARGE,
  RECEIPT_TOO_MANY_PAGES,
  RECEIPT_UNREADABLE,
  ReceiptValidatorService,
} from './receipt-validator.service.js';

async function pdf(
  pages = 1,
  build?: (document: PDFDocument) => void,
  useObjectStreams = false,
): Promise<Buffer> {
  const document = await PDFDocument.create();
  for (let index = 0; index < pages; index += 1) document.addPage();
  build?.(document);
  return Buffer.from(await document.save({ useObjectStreams }));
}

/** Adds a page annotation with a link action, like bank receipts carry. */
function addLink(document: PDFDocument): void {
  const page = document.getPage(0);
  const link = document.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [0, 0, 100, 20],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://bank.example') },
  });
  page.node.set(PDFName.of('Annots'), document.context.obj([link]));
}

function addOpenAction(document: PDFDocument, kind: 'JavaScript' | 'Launch') {
  const action = document.context.obj(
    kind === 'JavaScript'
      ? { S: 'JavaScript', JS: PDFString.of('app.alert(1)') }
      : { S: 'Launch', F: PDFString.of('calc.exe') },
  );
  document.catalog.set(PDFName.of('OpenAction'), action);
}

describe('ReceiptValidatorService', () => {
  const validator = new ReceiptValidatorService();
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'receipt-validator-test-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function validate(bytes: Buffer | string, limit?: number) {
    const path = join(directory, 'receipt');
    await writeFile(path, bytes);
    return validator.validateFile(path, limit ?? bytes.length + 1);
  }

  it('accepts a structurally valid bounded PDF', async () => {
    await expect(validate(await pdf())).resolves.toBeUndefined();
  });

  it('accepts a PDF with hyperlinks', async () => {
    await expect(validate(await pdf(1, addLink))).resolves.toBeUndefined();
  });

  it('accepts a PDF that uses object streams', async () => {
    await expect(
      validate(await pdf(1, addLink, true)),
    ).resolves.toBeUndefined();
  });

  it('accepts a header preceded by junk within the first 1024 bytes', async () => {
    const bytes = Buffer.concat([Buffer.from('﻿junk\n'), await pdf()]);
    await expect(validate(bytes)).resolves.toBeUndefined();
  });

  it('does not mistake /JS-prefixed names for JavaScript', async () => {
    const bytes = await pdf(1, (document) => {
      document.catalog.set(PDFName.of('JSFont'), PDFName.of('Helvetica'));
    });
    await expect(validate(bytes)).resolves.toBeUndefined();
  });

  it('accepts an encrypted PDF', async () => {
    const bytes = await pdf(1, (document) => {
      // A minimal standard security handler dictionary: pdf-lib does not
      // write encrypted files, but the loader only needs to see /Encrypt.
      const encrypt = document.context.obj({
        Filter: 'Standard',
        V: 1,
        R: 2,
        O: PDFString.of('x'.repeat(32)),
        U: PDFString.of('x'.repeat(32)),
        P: -44,
      });
      document.context.trailerInfo.Encrypt = document.context.register(encrypt);
    });
    await expect(validate(bytes)).resolves.toBeUndefined();
  });

  it('rejects non-PDF content', async () => {
    await expect(validate('not a pdf')).rejects.toThrow(RECEIPT_NOT_PDF);
  });

  it('rejects files over the size limit', async () => {
    const bytes = await pdf();
    await expect(validate(bytes, bytes.length - 1)).rejects.toThrow(
      RECEIPT_TOO_LARGE,
    );
  });

  it('rejects JavaScript and Launch actions', async () => {
    await expect(
      validate(await pdf(1, (d) => addOpenAction(d, 'JavaScript'))),
    ).rejects.toThrow(RECEIPT_ACTIVE_CONTENT);
    await expect(
      validate(await pdf(1, (d) => addOpenAction(d, 'Launch'))),
    ).rejects.toThrow(RECEIPT_ACTIVE_CONTENT);
  });

  it('finds JavaScript hidden inside a compressed object stream', async () => {
    const bytes = await pdf(1, (d) => addOpenAction(d, 'JavaScript'), true);
    await expect(validate(bytes)).rejects.toThrow(RECEIPT_ACTIVE_CONTENT);
  });

  it('rejects more than 20 pages', async () => {
    await expect(validate(await pdf(21))).rejects.toThrow(
      RECEIPT_TOO_MANY_PAGES,
    );
  });

  it('rejects a PDF header with no readable document', async () => {
    await expect(validate('%PDF-1.7\n%%EOF')).rejects.toThrow(
      RECEIPT_UNREADABLE,
    );
  });
});

describe('screenshot signature detection', () => {
  it('detects JPEG, PNG and WebP by content and rejects a fake .png', async () => {
    const { detectImageMimeType } =
      await import('./receipt-validator.service.js');
    expect(detectImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(
      'image/jpeg',
    );
    expect(
      detectImageMimeType(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      ),
    ).toBe('image/png');
    expect(detectImageMimeType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe(
      'image/webp',
    );
    const directory = await mkdtemp(join(tmpdir(), 'shot-'));
    try {
      const fake = join(directory, 'screenshot.png');
      await writeFile(fake, '%PDF-1.7 not an image');
      await expect(
        new ReceiptValidatorService().validateImage(fake, 1_000_000),
      ).rejects.toThrow('Screenshot is not a supported image');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
