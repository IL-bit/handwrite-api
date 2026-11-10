import { readFile, stat } from 'node:fs/promises';
import { BadRequestException, Injectable } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';

const PDF_SIGNATURE = Buffer.from('%PDF-');
const FORBIDDEN_PDF_TOKENS = [
  '/JavaScript',
  '/JS',
  '/EmbeddedFile',
  '/Launch',
  '/URI',
] as const;

@Injectable()
export class ReceiptValidatorService {
  async validateFile(
    path: string,
    maximumSize: number,
    maximumPages = 20,
  ): Promise<void> {
    const metadata = await stat(path);
    if (metadata.size <= 0 || metadata.size > maximumSize) {
      throw new BadRequestException('Receipt size is not allowed');
    }
    const bytes = await readFile(path);
    if (!bytes.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE)) {
      throw new BadRequestException('Receipt is not a valid PDF');
    }
    const latin = bytes.toString('latin1');
    const objectCount = latin.match(/\b\d+\s+\d+\s+obj\b/g)?.length ?? 0;
    if (objectCount === 0 || objectCount > 10_000) {
      throw new BadRequestException('Receipt object count is not allowed');
    }
    if (FORBIDDEN_PDF_TOKENS.some((token) => latin.includes(token))) {
      throw new BadRequestException('Active PDF content is not allowed');
    }
    try {
      const document = await PDFDocument.load(bytes, {
        ignoreEncryption: false,
        throwOnInvalidObject: true,
        updateMetadata: false,
      });
      const pages = document.getPageCount();
      if (pages <= 0 || pages > maximumPages) {
        throw new BadRequestException('Receipt page count is not allowed');
      }
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Receipt is not a valid PDF');
    }
  }
}
