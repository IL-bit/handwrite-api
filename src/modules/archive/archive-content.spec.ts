import {
  assertSafeArchivePath,
  buildArchiveReport,
  canonicalJson,
  buildArchiveManifest,
  parseArchiveManifest,
  sha256,
  validateSourceEntries,
} from './archive-content.js';
import { calculateDeleteAfter, isDeleteEligible } from './archive-retention.js';
import type { ArchiveSourceSnapshot } from './archive.types.js';

function snapshot(): ArchiveSourceSnapshot {
  return {
    schemaVersion: 1,
    generatorVersion: '1.0.0',
    orderId: 'order-id',
    orderPublicId: '00000000-0000-0000-0000-000000000001',
    orderVersion: 4,
    orderStatus: 'COMPLETED',
    compilationId: 'compilation-id',
    compilerVersion: 'compiler-1',
    productionJobIds: ['job-id'],
    plotterProfileVersions: [1],
    paymentConfirmed: true,
    receiptIncluded: false,
    entries: [
      {
        id: 'file-id',
        path: 'ORDER-00000000-0000-0000-0000-000000000001/DOCX/source.docx',
        kind: 'SOURCE_DOCX',
        sha256: sha256('docx'),
        sizeBytes: 4,
        pageNumber: null,
        toolCode: null,
      },
    ],
    events: [
      {
        type: 'SAFE_*_EVENT',
        actorKind: 'SYSTEM',
        createdAt: '2026-11-10T00:00:00.000Z',
      },
    ],
    warnings: ['manual_[review]'],
  };
}

describe('archive content', () => {
  it('serializes canonical JSON independently of key insertion order', () => {
    expect(canonicalJson({ z: 1, a: { y: 2, x: 3 } })).toBe(
      canonicalJson({ a: { x: 3, y: 2 }, z: 1 }),
    );
  });

  it('round-trips the versioned manifest schema', () => {
    const value = snapshot();
    const manifest = buildArchiveManifest({
      archiveId: 'archive-id',
      archiveVersion: 1,
      generatedAt: new Date('2026-11-10T00:00:00.000Z'),
      sourceSnapshotChecksum: sha256(canonicalJson(value)),
      retentionHours: 48,
      snapshot: value,
      entries: value.entries.map((entry) => ({
        ...entry,
        sensitive: false,
      })),
    });
    expect(
      parseArchiveManifest(JSON.parse(canonicalJson(manifest)) as unknown),
    ).toEqual(manifest);
  });

  it('rejects Zip Slip and case-colliding paths', () => {
    expect(() => assertSafeArchivePath('../receipt.pdf')).toThrow(
      'ARCHIVE_UNSAFE_ENTRY_PATH',
    );
    expect(() => assertSafeArchivePath('C:\\receipt.pdf')).toThrow(
      'ARCHIVE_UNSAFE_ENTRY_PATH',
    );
    const entry = snapshot().entries[0]!;
    expect(() =>
      validateSourceEntries([
        entry,
        { ...entry, id: 'other', path: entry.path.toUpperCase() },
      ]),
    ).toThrow('ARCHIVE_ENTRY_PATH_COLLISION');
  });

  it('escapes Markdown and excludes receipt/storage/payment details', () => {
    const report = buildArchiveReport(snapshot());
    expect(report).toContain('SAFE\\_\\*\\_EVENT');
    expect(report).toContain('manual\\_\\[review\\]');
    expect(report).toContain('Receipt included: no');
    expect(report).not.toMatch(
      /storageKey|transactionHash|telegramId|receipt\.pdf/,
    );
  });

  it('starts the fixed retention window only after confirmed download', () => {
    const firstDownload = new Date('2026-11-10T12:00:00.000Z');
    const deleteAfter = calculateDeleteAfter(firstDownload, 48);
    expect(deleteAfter.toISOString()).toBe('2026-11-12T12:00:00.000Z');
    expect(
      isDeleteEligible({
        firstDownloadedAt: firstDownload,
        deleteAfter,
        now: new Date('2026-11-12T11:59:59.999Z'),
        activeDownloads: 0,
      }),
    ).toBe(false);
    expect(
      isDeleteEligible({
        firstDownloadedAt: firstDownload,
        deleteAfter,
        now: deleteAfter,
        activeDownloads: 0,
      }),
    ).toBe(true);
  });
});
