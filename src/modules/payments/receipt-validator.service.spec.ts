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
