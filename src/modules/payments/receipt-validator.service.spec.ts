import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { ReceiptValidatorService } from './receipt-validator.service.js';

describe('ReceiptValidatorService', () => {
  const validator = new ReceiptValidatorService();
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'receipt-validator-test-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('accepts a structurally valid bounded PDF', async () => {
    const document = await PDFDocument.create();
    document.addPage();
    const bytes = await document.save({ useObjectStreams: false });
    const path = join(directory, 'receipt.pdf');
    await writeFile(path, bytes);

    await expect(
      validator.validateFile(path, bytes.length + 1),
    ).resolves.toBeUndefined();
  });

  it('rejects renamed and active-content files', async () => {
    const invalidPath = join(directory, 'renamed.pdf');
    await writeFile(invalidPath, 'not a pdf');
    await expect(validator.validateFile(invalidPath, 100)).rejects.toThrow(
      'not a valid PDF',
    );

    const document = await PDFDocument.create();
    document.addPage();
    const activePath = join(directory, 'active.pdf');
    const bytes = Buffer.concat([
      Buffer.from(await document.save({ useObjectStreams: false })),
      Buffer.from('\n/JavaScript'),
    ]);
    await writeFile(activePath, bytes);
    await expect(
      validator.validateFile(activePath, bytes.length + 1),
    ).rejects.toThrow('Active PDF content is not allowed');
  });
});

describe('screenshot signature detection', () => {
  it('detects JPEG, PNG and WebP by content and rejects a fake .png', async () => {
    const { detectImageMimeType, ReceiptValidatorService } =
      await import('./receipt-validator.service.js');
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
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
