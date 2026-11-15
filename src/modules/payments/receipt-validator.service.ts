import { readFile, stat } from 'node:fs/promises';
import { BadRequestException, Injectable } from '@nestjs/common';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFStream,
  type PDFObject,
} from 'pdf-lib';

/** Stable receipt rejection codes, carried as the exception message. */
export const RECEIPT_TOO_LARGE = 'RECEIPT_TOO_LARGE';
export const RECEIPT_NOT_PDF = 'RECEIPT_NOT_PDF';
export const RECEIPT_ACTIVE_CONTENT = 'RECEIPT_ACTIVE_CONTENT';
export const RECEIPT_UNREADABLE = 'RECEIPT_UNREADABLE';
export const RECEIPT_TOO_MANY_PAGES = 'RECEIPT_TOO_MANY_PAGES';

export const RECEIPT_ERROR_CODES = [
  RECEIPT_TOO_LARGE,
  RECEIPT_NOT_PDF,
  RECEIPT_ACTIVE_CONTENT,
  RECEIPT_UNREADABLE,
  RECEIPT_TOO_MANY_PAGES,
] as const;
export type ReceiptErrorCode = (typeof RECEIPT_ERROR_CODES)[number];

export function isReceiptErrorCode(value: unknown): value is ReceiptErrorCode {
  return (
    typeof value === 'string' &&
    (RECEIPT_ERROR_CODES as readonly string[]).includes(value)
  );
}

const PDF_SIGNATURE = Buffer.from('%PDF-');
/** The PDF spec allows junk before the header within the first 1024 bytes. */
const PDF_SIGNATURE_WINDOW = 1024;
/**
 * Executable or embedding PDF features. Links (`/URI`) are deliberately
 * allowed: bank receipts nearly always carry them and they never execute.
 * `/JS` is matched as a whole token so names like `/JSFont` do not trip it.
 */
const ACTIVE_CONTENT_PATTERN =
  /\/(?:JavaScript|Launch|EmbeddedFiles?)(?![A-Za-z0-9])|\/JS(?=[\s/<([\]>])/u;
const ACTIVE_CONTENT_NAMES = new Set([
  '/JavaScript',
  '/JS',
  '/Launch',
  '/EmbeddedFile',
  '/EmbeddedFiles',
]);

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

/** True when a dictionary, or any value nested in it, uses active content. */
function hasActiveContent(object: PDFObject, depth = 0): boolean {
  // Indirect objects are visited by the caller; nesting is shallow in
  // practice, the bound only guards against hostile direct nesting.
  if (depth > 32) return true;
  if (object instanceof PDFStream) return hasActiveContent(object.dict, depth);
  if (object instanceof PDFArray) {
    return object.asArray().some((value) => hasActiveContent(value, depth + 1));
  }
  if (!(object instanceof PDFDict)) return false;
  for (const [key, value] of object.entries()) {
    if (ACTIVE_CONTENT_NAMES.has(key.asString())) return true;
    if (
      key.asString() === '/S' &&
      value instanceof PDFName &&
      ACTIVE_CONTENT_NAMES.has(value.asString())
    ) {
      return true;
    }
    if (hasActiveContent(value, depth + 1)) return true;
  }
  return false;
}

/** Checks every object, including the ones unpacked from object streams. */
function hasActiveContentObjects(document: PDFDocument): boolean {
  return document.context
    .enumerateIndirectObjects()
    .some(([, object]) => hasActiveContent(object));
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

  /**
   * Bank card receipt: a readable PDF without executable content. Every
   * rejection throws a `BadRequestException` whose message is a
   * `ReceiptErrorCode`, so the bot can tell the client what to fix.
   */
  async validateFile(
    path: string,
    maximumSize: number,
    maximumPages = 20,
  ): Promise<void> {
    const metadata = await stat(path);
    if (metadata.size <= 0 || metadata.size > maximumSize) {
      throw new BadRequestException(RECEIPT_TOO_LARGE);
    }
    const bytes = await readFile(path);
    const header = bytes.subarray(0, PDF_SIGNATURE_WINDOW);
    if (header.indexOf(PDF_SIGNATURE) < 0) {
      throw new BadRequestException(RECEIPT_NOT_PDF);
    }
    if (ACTIVE_CONTENT_PATTERN.test(bytes.toString('latin1'))) {
      throw new BadRequestException(RECEIPT_ACTIVE_CONTENT);
    }
    let document: PDFDocument;
    try {
      // Receipts are often encrypted with an empty user password (edit
      // protection) and generators deviate from the spec in small ways.
      document = await PDFDocument.load(bytes, {
        ignoreEncryption: true,
        throwOnInvalidObject: false,
        updateMetadata: false,
      });
    } catch {
      throw new BadRequestException(RECEIPT_UNREADABLE);
    }
    let pages: number;
    try {
      pages = document.getPageCount();
    } catch {
      throw new BadRequestException(RECEIPT_UNREADABLE);
    }
    if (pages <= 0) throw new BadRequestException(RECEIPT_UNREADABLE);
    if (pages > maximumPages) {
      throw new BadRequestException(RECEIPT_TOO_MANY_PAGES);
    }
    if (hasActiveContentObjects(document)) {
      throw new BadRequestException(RECEIPT_ACTIVE_CONTENT);
    }
  }
}
