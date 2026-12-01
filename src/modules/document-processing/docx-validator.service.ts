import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import type { EnvironmentVariables } from '../../config/app.config.js';

const REQUIRED_PARTS = new Set([
  '[Content_Types].xml',
  '_rels/.rels',
  'word/document.xml',
]);
const CAPTURED_PARTS = new Set([
  ...REQUIRED_PARTS,
  'word/styles.xml',
  // list numbers and bullets
  'word/numbering.xml',
  // pictures: the relationships name the media part of each one
  'word/_rels/document.xml.rels',
]);
/** Picture files the compiler draws (PNG / JPEG; others are refused there). */
const CAPTURED_MEDIA = /^word\/media\/[^/]+\.(png|jpe?g)$/iu;
const MAX_MEDIA_PART_BYTES = 20_000_000;
const DOCX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const MAX_XML_PART_BYTES = 10_000_000;

export interface ValidatedDocx {
  parts: Map<string, Buffer>;
  entryCount: number;
  uncompressedBytes: number;
}

export class InvalidDocxError extends BadRequestException {
  constructor(readonly code: string) {
    super('The document is not a supported DOCX file');
  }
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(
      path,
      { lazyEntries: true, decodeStrings: true },
      (error, zip) => {
        if (error !== null || zip === undefined) {
          reject(error instanceof Error ? error : new Error('ZIP_OPEN_FAILED'));
        } else resolve(zip);
      },
    );
  });
}

function readEntry(zip: ZipFile, entry: Entry): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error !== null || stream === undefined) {
        reject(error instanceof Error ? error : new Error('ZIP_ENTRY_FAILED'));
        return;
      }
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
  });
}

function isUnsafeEntryName(name: string): boolean {
  const normalized = name.replaceAll('\\', '/');
  return (
    name.includes('\\') ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/u.test(normalized) ||
    normalized.split('/').includes('..') ||
    normalized.includes('\0')
  );
}

/** Relationship type of a hyperlink: a web address, never fetched. */
const HYPERLINK_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';

/**
 * An external relationship other than a hyperlink (a linked picture or
 * object, an attached template, a frame source) — something a renderer
 * could try to load. Hyperlinks (a URL in the text, a reference list) are
 * allowed: they are only text for the pen.
 */
export function hasUnsafeExternalRelationship(rels: string): boolean {
  for (const [element] of rels.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/gu)) {
    if (!/\bTargetMode\s*=\s*["']External["']/iu.test(element)) continue;
    const type = /\bType\s*=\s*["']([^"']*)["']/u.exec(element)?.[1];
    if (type !== HYPERLINK_RELATIONSHIP) return true;
  }
  return false;
}

function assertSafeXml(xml: Buffer, relationshipPart: boolean): void {
  const prefix = xml.subarray(0, 16_384).toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/iu.test(prefix)) {
    throw new InvalidDocxError('DOCX_UNSAFE_XML');
  }
  if (
    relationshipPart &&
    /TargetMode\s*=\s*["']External["']/iu.test(xml.toString('utf8')) &&
    hasUnsafeExternalRelationship(xml.toString('utf8'))
  ) {
    throw new InvalidDocxError('DOCX_EXTERNAL_RELATIONSHIP');
  }
}

@Injectable()
export class DocxValidatorService {
  private readonly maxEntries: number;
  private readonly maxUncompressedBytes: number;
  private readonly maxCompressionRatio: number;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.maxEntries = config.get('DOCUMENT_MAX_ZIP_ENTRIES', { infer: true });
    this.maxUncompressedBytes = config.get('DOCUMENT_MAX_UNCOMPRESSED_BYTES', {
      infer: true,
    });
    this.maxCompressionRatio = config.get('DOCUMENT_MAX_COMPRESSION_RATIO', {
      infer: true,
    });
  }

  async validateFile(path: string): Promise<ValidatedDocx> {
    let zip: ZipFile;
    try {
      zip = await openZip(path);
    } catch {
      throw new InvalidDocxError('DOCX_INVALID_ZIP');
    }

    return new Promise<ValidatedDocx>((resolve, reject) => {
      const seen = new Set<string>();
      const parts = new Map<string, Buffer>();
      let entryCount = 0;
      let totalUncompressed = 0;
      let finished = false;

      const fail = (error: unknown) => {
        if (finished) return;
        finished = true;
        zip.close();
        const unsafePathError =
          error instanceof Error &&
          /invalid relative path|absolute path/iu.test(error.message);
        reject(
          error instanceof InvalidDocxError
            ? error
            : unsafePathError
              ? new InvalidDocxError('DOCX_UNSAFE_PATH')
              : new InvalidDocxError('DOCX_INVALID_ZIP'),
        );
      };

      zip.on('error', fail);
      zip.on('entry', (entry: Entry) => {
        void (async () => {
          entryCount += 1;
          if (entryCount > this.maxEntries) {
            throw new InvalidDocxError('DOCX_TOO_MANY_ENTRIES');
          }
          if (isUnsafeEntryName(entry.fileName)) {
            throw new InvalidDocxError('DOCX_UNSAFE_PATH');
          }
          if (seen.has(entry.fileName)) {
            throw new InvalidDocxError('DOCX_DUPLICATE_ENTRY');
          }
          seen.add(entry.fileName);
          totalUncompressed += entry.uncompressedSize;
          if (totalUncompressed > this.maxUncompressedBytes) {
            throw new InvalidDocxError('DOCX_UNCOMPRESSED_LIMIT');
          }
          const ratio =
            entry.uncompressedSize / Math.max(entry.compressedSize, 1);
          if (ratio > this.maxCompressionRatio) {
            throw new InvalidDocxError('DOCX_COMPRESSION_RATIO');
          }
          if (entry.fileName === 'EncryptedPackage') {
            throw new InvalidDocxError('DOCX_ENCRYPTED');
          }
          const isXml =
            entry.fileName.endsWith('.xml') || entry.fileName.endsWith('.rels');
          if (isXml && entry.uncompressedSize > MAX_XML_PART_BYTES) {
            throw new InvalidDocxError('DOCX_XML_PART_TOO_LARGE');
          }
          const isMedia =
            CAPTURED_MEDIA.test(entry.fileName) &&
            entry.uncompressedSize <= MAX_MEDIA_PART_BYTES;
          if (isXml || CAPTURED_PARTS.has(entry.fileName) || isMedia) {
            const body = await readEntry(zip, entry);
            if (isXml) assertSafeXml(body, entry.fileName.endsWith('.rels'));
            if (CAPTURED_PARTS.has(entry.fileName) || isMedia) {
              parts.set(entry.fileName, body);
            }
          }
          zip.readEntry();
        })().catch(fail);
      });
      zip.on('end', () => {
        if (finished) return;
        try {
          for (const required of REQUIRED_PARTS) {
            if (!seen.has(required)) {
              throw new InvalidDocxError('DOCX_REQUIRED_PART_MISSING');
            }
          }
          const contentTypes = parts
            .get('[Content_Types].xml')
            ?.toString('utf8');
          if (
            contentTypes === undefined ||
            !contentTypes.includes(DOCX_CONTENT_TYPE)
          ) {
            throw new InvalidDocxError('DOCX_CONTENT_TYPE_INVALID');
          }
          const relationships = parts.get('_rels/.rels')?.toString('utf8');
          if (
            relationships === undefined ||
            !relationships.includes('officeDocument') ||
            !relationships.includes('word/document.xml')
          ) {
            throw new InvalidDocxError('DOCX_RELATIONSHIP_INVALID');
          }
          finished = true;
          resolve({ parts, entryCount, uncompressedBytes: totalUncompressed });
        } catch (error) {
          fail(error);
        }
      });
      zip.readEntry();
    });
  }
}
