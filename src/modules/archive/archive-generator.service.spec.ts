import { Readable } from 'node:stream';
import { ConfigService } from '@nestjs/config';
import { fromBuffer, type Entry, type ZipFile } from 'yauzl';
import type { EnvironmentVariables } from '../../config/app.config.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { MemoryStorageAdapter } from '../storage/adapters/memory-storage.adapter.js';
import { canonicalJson, sha256 } from './archive-content.js';
import { ArchiveGeneratorService } from './archive-generator.service.js';
import type { ArchiveSourceSnapshot } from './archive.types.js';

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function listEntries(buffer: Buffer): Promise<string[]> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, zipFile?: ZipFile) => {
      if (error !== null || zipFile === undefined) {
        reject(error ?? new Error('ZIP_OPEN_FAILED'));
        return;
      }
      const entries: string[] = [];
      zipFile.on('entry', (entry: Entry) => {
        entries.push(entry.fileName);
        zipFile.readEntry();
      });
      zipFile.once('error', reject);
      zipFile.once('end', () => resolve(entries));
      zipFile.readEntry();
    });
  });
}

describe('ArchiveGeneratorService', () => {
  const source = Buffer.from('docx');
  const nc = Buffer.from('G21\nM2\n');
  const productionManifest = Buffer.from('{"schemaVersion":1}\n');
  const snapshot: ArchiveSourceSnapshot = {
    schemaVersion: 1,
    generatorVersion: '1.0.0',
    orderId: 'order-id',
    orderPublicId: '00000000-0000-0000-0000-000000000001',
    orderVersion: 5,
    orderStatus: 'COMPLETED',
    compilationId: 'compilation-id',
    compilerVersion: 'compiler-1',
    productionJobIds: ['production-id'],
    plotterProfileVersions: [1],
    paymentConfirmed: true,
    receiptIncluded: false,
    entries: [
      {
        id: 'source-id',
        path: 'ORDER-00000000-0000-0000-0000-000000000001/DOCX/source.docx',
        kind: 'SOURCE_DOCX',
        sha256: sha256(source),
        sizeBytes: source.length,
        pageNumber: null,
        toolCode: null,
      },
      {
        id: 'nc-id',
        path: 'ORDER-00000000-0000-0000-0000-000000000001/NC/page-001/01-blue.nc',
        kind: 'NC',
        sha256: sha256(nc),
        sizeBytes: nc.length,
        pageNumber: 1,
        toolCode: 'BLUE',
      },
      {
        id: 'manifest-id',
        path: 'ORDER-00000000-0000-0000-0000-000000000001/NC/production-manifest.json',
        kind: 'PRODUCTION_MANIFEST',
        sha256: sha256(productionManifest),
        sizeBytes: productionManifest.length,
        pageNumber: null,
        toolCode: null,
      },
    ],
    events: [],
    warnings: [],
  };

  let storage: MemoryStorageAdapter;
  let generator: ArchiveGeneratorService;

  beforeEach(async () => {
    storage = new MemoryStorageAdapter();
    await storage.put(Readable.from(source), 'source', 'application/docx');
    await storage.put(Readable.from(nc), 'nc', 'text/plain');
    await storage.put(
      Readable.from(productionManifest),
      'production-manifest',
      'application/json',
    );
    const keys: Record<string, string> = {
      'source-id': 'source',
      'nc-id': 'nc',
      'manifest-id': 'production-manifest',
    };
    const prisma = {
      orderFile: {
        findUnique: ({ where }: { where: { id: string } }) =>
          Promise.resolve({ storageKey: keys[where.id] }),
      },
      productionArtifact: {
        findUnique: ({ where }: { where: { id: string } }) =>
          Promise.resolve({ storageKey: keys[where.id] }),
      },
    } as unknown as PrismaService;
    const config = new ConfigService<EnvironmentVariables, true>({
      ARCHIVE_MAX_ENTRIES: 20,
      ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES: 1_000_000,
      ARCHIVE_MAX_FILE_SIZE_BYTES: 1_000_000,
      ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS: 48,
    });
    generator = new ArchiveGeneratorService(storage, config, prisma);
  });

  it('streams a deterministic standard ZIP with the approved entries', async () => {
    const input = {
      id: 'archive-id',
      version: 1,
      createdAt: new Date('2026-11-10T00:00:00.000Z'),
      sourceSnapshot: snapshot,
      sourceSnapshotChecksum: sha256(canonicalJson(snapshot)),
    };
    const first = await generator.generate(input);
    const firstBody = await readAll(
      await storage.openReadStream(first.storageKey),
    );
    const second = await generator.generate(input);
    const secondBody = await readAll(
      await storage.openReadStream(second.storageKey),
    );
    expect(first.sha256).toBe(second.sha256);
    expect(firstBody.equals(secondBody)).toBe(true);
    await expect(listEntries(firstBody)).resolves.toEqual([
      'ORDER-00000000-0000-0000-0000-000000000001/DOCX/source.docx',
      'ORDER-00000000-0000-0000-0000-000000000001/NC/page-001/01-blue.nc',
      'ORDER-00000000-0000-0000-0000-000000000001/NC/production-manifest.json',
      'ORDER-00000000-0000-0000-0000-000000000001/report.md',
      'ORDER-00000000-0000-0000-0000-000000000001/manifest.json',
    ]);
  });

  it('does not publish an archive when a source checksum changes', async () => {
    await storage.put(Readable.from('evil'), 'source', 'application/docx');
    await expect(
      generator.generate({
        id: 'failed-archive',
        version: 1,
        createdAt: new Date('2026-11-10T00:00:00.000Z'),
        sourceSnapshot: snapshot,
        sourceSnapshotChecksum: sha256(canonicalJson(snapshot)),
      }),
    ).rejects.toThrow('SOURCE_CHECKSUM_MISMATCH');
    await expect(
      storage.stat('archives/order-id/v1-failed-archive.zip'),
    ).resolves.toBeNull();
  });

  it('rejects configured file and entry limits before reading sources', async () => {
    const limited = new ArchiveGeneratorService(
      storage,
      new ConfigService<EnvironmentVariables, true>({
        ARCHIVE_MAX_ENTRIES: 4,
        ARCHIVE_MAX_UNCOMPRESSED_SIZE_BYTES: 1_000_000,
        ARCHIVE_MAX_FILE_SIZE_BYTES: 3,
        ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS: 48,
      }),
      {} as unknown as PrismaService,
    );
    await expect(
      limited.generate({
        id: 'limited-archive',
        version: 1,
        createdAt: new Date('2026-11-10T00:00:00.000Z'),
        sourceSnapshot: snapshot,
        sourceSnapshotChecksum: sha256(canonicalJson(snapshot)),
      }),
    ).rejects.toThrow('ARCHIVE_LIMIT_EXCEEDED');
  });
});
