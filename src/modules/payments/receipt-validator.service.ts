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

export type ScreenshotMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

/** Detects JPEG / PNG / WebP by file signature, never by extension. */
export function detectImageMimeType(bytes: Buffer): ScreenshotMimeType | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

@Injectable()
export class ReceiptValidatorService {
  /** USDT transfer screenshot: JPEG, PNG or WebP by signature. */
  async validateImage(
    path: string,
    maximumSize: number,
  ): Promise<ScreenshotMimeType> {
    const metadata = await stat(path);
    if (metadata.size <= 0 || metadata.size > maximumSize) {
      throw new BadRequestException('Screenshot size is not allowed');
    }
    const handle = await readFile(path);
    const detected = detectImageMimeType(handle.subarray(0, 16));
    if (detected === null) {
      throw new BadRequestException('Screenshot is not a supported image');
    }
    return detected;
  }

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
