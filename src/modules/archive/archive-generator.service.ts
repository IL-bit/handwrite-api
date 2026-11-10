import { createHash } from 'node:crypto';
import {
  PassThrough,
  Transform,
  type Readable,
  type TransformCallback,
} from 'node:stream';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ZipFile } from 'yazl';
import {
  fromRandomAccessReader,
  RandomAccessReader,
  type Entry,
  type ZipFile as ReadZipFile,
} from 'yauzl';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import {
  buildArchiveManifest,
  buildArchiveReport,
  canonicalJson,
  parseArchiveSnapshot,
  parseArchiveManifest,
  sha256,
  validateSourceEntries,
} from './archive-content.js';
import type {
  ArchiveManifestEntry,
  ArchiveSourceEntry,
  GeneratedArchive,
} from './archive.types.js';

const ZIP_TIMESTAMP = new Date('1980-01-01T00:00:00.000Z');

class ValidatingTransform extends Transform {
  private readonly hash = createHash('sha256');
  private size = 0;

  constructor(private readonly entry: ArchiveSourceEntry) {
    super();
  }

  override _transform(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: TransformCallback,
  ): void {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk, encoding);
    this.size += buffer.length;
    if (this.size > this.entry.sizeBytes) {
      callback(new Error('SOURCE_CHECKSUM_MISMATCH'));
      return;
    }
    this.hash.update(buffer);
    callback(null, buffer);
  }

  override _flush(callback: TransformCallback): void {
    if (
      this.size !== this.entry.sizeBytes ||
      this.hash.digest('hex') !== this.entry.sha256
    ) {
      callback(new Error('SOURCE_CHECKSUM_MISMATCH'));
      return;
    }
    callback();
  }
}

class StorageRandomAccessReader extends RandomAccessReader {
  constructor(
    private readonly storage: StoragePort,
    private readonly key: string,
  ) {
    super();
  }

  override _readStreamForRange(start: number, end: number): Readable {
    const output = new PassThrough();
    void this.storage.readRange(this.key, start, end - start).then(
      (body) => output.end(body),
      (error: unknown) =>
        output.destroy(
          error instanceof Error
            ? error
            : new Error('ARCHIVE_RANGE_READ_FAILED'),
        ),
    );
    return output;
  }
}

@Injectable()
export class ArchiveGeneratorService {
  constructor(
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly prisma: PrismaService,
  ) {}

  async generate(input: {
    id: string;
    version: number;
    createdAt: Date;
    sourceSnapshot: unknown;
    sourceSnapshotChecksum: string;
  }): Promise<GeneratedArchive> {
    const snapshot = parseArchiveSnapshot(input.sourceSnapshot);
    if (sha256(canonicalJson(snapshot)) !== input.sourceSnapshotChecksum) {
      throw new Error('SOURCE_SNAPSHOT_CHECKSUM_MISMATCH');
    }
    validateSourceEntries(snapshot.entries);
    const sourceEntries = [...snapshot.entries].sort((left, right) =>
      left.path.localeCompare(right.path),
    );
    const maxEntries = this.config.get('ARCHIVE_MAX_ENTRIES', { infer: true });
    const maxFileSize = this.config.get('ARCHIVE_MAX_FILE_SIZE_BYTES', {
      infer: true,
    });
    const maxTotalSize = this.config.get(
      'ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES',
      { infer: true },
    );
    const totalSize = sourceEntries.reduce(
      (sum, entry) => sum + entry.sizeBytes,
      0,
    );
    if (
      sourceEntries.length + 2 > maxEntries ||
      sourceEntries.some((entry) => entry.sizeBytes > maxFileSize) ||
      totalSize > maxTotalSize
    ) {
      throw new ConflictException('ARCHIVE_LIMIT_EXCEEDED');
    }

    const report = Buffer.from(buildArchiveReport(snapshot), 'utf8');
    const root = `ORDER-${snapshot.orderPublicId}`;
    const reportPath = `${root}/report.md`;
    const manifestEntries: ArchiveManifestEntry[] = [
      ...sourceEntries.map((entry) => ({
        path: entry.path,
        kind: entry.kind,
        pageNumber: entry.pageNumber,
        toolCode: entry.toolCode,
        sizeBytes: entry.sizeBytes,
        sha256: entry.sha256,
        sensitive: false,
      })),
      {
        path: reportPath,
        kind: 'REPORT',
        pageNumber: null,
        toolCode: null,
        sizeBytes: report.length,
        sha256: sha256(report),
        sensitive: false,
      },
    ];
    const manifest = buildArchiveManifest({
      archiveId: input.id,
      archiveVersion: input.version,
      generatedAt: input.createdAt,
      sourceSnapshotChecksum: input.sourceSnapshotChecksum,
      retentionHours: this.config.get(
        'ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS',
        {
          infer: true,
        },
      ),
      snapshot,
      entries: manifestEntries,
    });
    parseArchiveManifest(JSON.parse(canonicalJson(manifest)) as unknown);
    const manifestBody = Buffer.from(`${canonicalJson(manifest)}\n`, 'utf8');
    const storageKey = `archives/${snapshot.orderId}/v${input.version}-${input.id}.zip`;
    const zip = new ZipFile();
    const outputHash = createHash('sha256');
    let outputSize = 0;
    const measuredOutput = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        outputSize += chunk.length;
        outputHash.update(chunk);
        callback(null, chunk);
      },
    });
    zip.once('error', (error: Error) => measuredOutput.destroy(error));
    zip.outputStream.once('error', (error: Error) =>
      measuredOutput.destroy(error),
    );
    zip.outputStream.pipe(measuredOutput);

    try {
      for (const entry of sourceEntries) {
        const storageKey = await this.resolveStorageKey(entry);
        const stat = await this.storage.stat(storageKey);
        if (stat === null || stat.size !== entry.sizeBytes) {
          throw new Error('SOURCE_CHECKSUM_MISMATCH');
        }
        const source = await this.storage.openReadStream(storageKey);
        const validatingStream = new ValidatingTransform(entry);
        source.once('error', (error) => validatingStream.destroy(error));
        validatingStream.once('error', (error) =>
          measuredOutput.destroy(error),
        );
        zip.addReadStream(source.pipe(validatingStream), entry.path, {
          mtime: ZIP_TIMESTAMP,
          mode: 0o100600,
          compress: true,
          size: entry.sizeBytes,
        });
      }
      zip.addBuffer(report, reportPath, {
        mtime: ZIP_TIMESTAMP,
        mode: 0o100600,
        compress: true,
      });
      zip.addBuffer(manifestBody, `${root}/manifest.json`, {
        mtime: ZIP_TIMESTAMP,
        mode: 0o100600,
        compress: true,
      });
      zip.end();
      await this.storage.put(measuredOutput, storageKey, 'application/zip');
      const stored = await this.storage.stat(storageKey);
      if (stored === null || stored.size !== outputSize) {
        throw new Error('ARCHIVE_STORAGE_VERIFICATION_FAILED');
      }
      await this.verifyZip(storageKey, stored.size, [
        ...sourceEntries.map((entry) => entry.path),
        reportPath,
        `${root}/manifest.json`,
      ]);
      return {
        storageKey,
        sha256: outputHash.digest('hex'),
        sizeBytes: outputSize,
        entryCount: sourceEntries.length + 2,
        manifestChecksum: sha256(manifestBody),
      };
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  private async resolveStorageKey(entry: ArchiveSourceEntry): Promise<string> {
    if (entry.kind === 'SOURCE_DOCX') {
      const file = await this.prisma.orderFile.findUnique({
        where: { id: entry.id },
        select: { storageKey: true },
      });
      if (file === null) throw new Error('ARCHIVE_SOURCE_NOT_FOUND');
      return file.storageKey;
    }
    const artifact = await this.prisma.productionArtifact.findUnique({
      where: { id: entry.id },
      select: { storageKey: true },
    });
    if (artifact === null) throw new Error('ARCHIVE_SOURCE_NOT_FOUND');
    return artifact.storageKey;
  }

  private verifyZip(
    storageKey: string,
    sizeBytes: number,
    expectedPaths: string[],
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const reader = new StorageRandomAccessReader(this.storage, storageKey);
      fromRandomAccessReader(
        reader,
        sizeBytes,
        { lazyEntries: true, validateEntrySizes: true },
        (error, zipFile?: ReadZipFile) => {
          if (error !== null || zipFile === undefined) {
            reject(error ?? new Error('ARCHIVE_ZIP_VERIFICATION_FAILED'));
            return;
          }
          const paths: string[] = [];
          zipFile.on('entry', (entry: Entry) => {
            paths.push(entry.fileName);
            zipFile.readEntry();
          });
          zipFile.once('error', reject);
          zipFile.once('end', () => {
            if (
              paths.length !== expectedPaths.length ||
              paths.some((path, index) => path !== expectedPaths[index])
            ) {
              reject(new Error('ARCHIVE_ZIP_ENTRY_MISMATCH'));
              return;
            }
            resolve();
          });
          zipFile.readEntry();
        },
      );
    });
  }
}
