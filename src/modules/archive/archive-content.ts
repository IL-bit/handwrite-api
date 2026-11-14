import { createHash } from 'node:crypto';
import type {
  ArchiveManifest,
  ArchiveManifestEntry,
  ArchiveSourceSnapshot,
} from './archive.types.js';

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}

export function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function assertSafeArchivePath(path: string): void {
  if (
    path.length === 0 ||
    path.length > 240 ||
    path.includes('\\') ||
    path.includes('\0') ||
    path.startsWith('/') ||
    /^[A-Za-z]:/.test(path) ||
    path
      .split('/')
      .some((part) => part === '' || part === '.' || part === '..') ||
    !/^[A-Za-z0-9._/-]+$/.test(path)
  ) {
    throw new Error('ARCHIVE_UNSAFE_ENTRY_PATH');
  }
}

export function validateSourceEntries(
  entries: ArchiveSourceSnapshot['entries'],
): void {
  const normalized = new Set<string>();
  for (const entry of entries) {
    assertSafeArchivePath(entry.path);
    if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0) {
      throw new Error('ARCHIVE_INVALID_ENTRY_SIZE');
    }
    if (!/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error('ARCHIVE_INVALID_ENTRY_CHECKSUM');
    }
    const key = entry.path.toLowerCase();
    if (normalized.has(key)) throw new Error('ARCHIVE_ENTRY_PATH_COLLISION');
    normalized.add(key);
  }
}

export function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()#+.!|>-])/g, '\\$1');
}

export function buildArchiveReport(snapshot: ArchiveSourceSnapshot): string {
  const lines = [
    '# Production archive report',
    '',
    `- Order: ${escapeMarkdown(snapshot.orderPublicId)}`,
    `- Order version: ${snapshot.orderVersion}`,
    `- Order status: ${snapshot.orderStatus}`,
    `- Compiler: ${escapeMarkdown(snapshot.compilerVersion)}`,
    `- Payment confirmed: ${snapshot.paymentConfirmed ? 'yes' : 'no'}`,
    `- Receipt included: no`,
    '',
    '## Production',
    '',
    `- Jobs: ${snapshot.productionJobIds.length}`,
    `- NC artifacts: ${snapshot.entries.filter((entry) => entry.kind === 'NC').length}`,
    '',
    '## Significant events',
    '',
    ...snapshot.events.map(
      (event) =>
        `- ${event.createdAt} — ${escapeMarkdown(event.type)} (${escapeMarkdown(event.actorKind)})`,
    ),
  ];
  if (snapshot.warnings.length > 0) {
    lines.push(
      '',
      '## Warnings',
      '',
      ...snapshot.warnings.map((warning) => `- ${escapeMarkdown(warning)}`),
    );
  }
  return `${lines.join('\n')}\n`;
}

export function buildArchiveManifest(input: {
  archiveId: string;
  archiveVersion: number;
  generatedAt: Date;
  sourceSnapshotChecksum: string;
  retentionHours: number;
  snapshot: ArchiveSourceSnapshot;
  entries: ArchiveManifestEntry[];
}): ArchiveManifest {
  return {
    schemaVersion: input.snapshot.schemaVersion,
    archive: { id: input.archiveId, version: input.archiveVersion },
    orderPublicId: input.snapshot.orderPublicId,
    generatedAt: input.generatedAt.toISOString(),
    sourceSnapshotChecksum: input.sourceSnapshotChecksum,
    versions: {
      compiler: input.snapshot.compilerVersion,
      generator: input.snapshot.generatorVersion,
      plotterProfiles: [...input.snapshot.plotterProfileVersions].sort(
        (left, right) => left - right,
      ),
    },
    entries: [...input.entries].sort((left, right) =>
      left.path.localeCompare(right.path),
    ),
    orderSummary: {
      version: input.snapshot.orderVersion,
      status: input.snapshot.orderStatus,
      paymentConfirmed: input.snapshot.paymentConfirmed,
    },
    productionSummary: {
      jobCount: input.snapshot.productionJobIds.length,
      ncEntryCount: input.entries.filter((entry) => entry.kind === 'NC').length,
    },
    retentionPolicy: {
      startsAfterConfirmedDownload: true,
      hours: input.retentionHours,
    },
    receiptPolicy: {
      included: false,
      reason: 'Owner approval is required before receipts may be archived',
    },
    warnings: [...input.snapshot.warnings],
  };
}

export function parseArchiveManifest(value: unknown): ArchiveManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('ARCHIVE_INVALID_MANIFEST');
  }
  const manifest = value as unknown as ArchiveManifest;
  if (
    !Number.isSafeInteger(manifest.schemaVersion) ||
    typeof manifest.archive?.id !== 'string' ||
    !Number.isSafeInteger(manifest.archive.version) ||
    typeof manifest.orderPublicId !== 'string' ||
    typeof manifest.generatedAt !== 'string' ||
    Number.isNaN(Date.parse(manifest.generatedAt)) ||
    !/^[a-f0-9]{64}$/.test(manifest.sourceSnapshotChecksum) ||
    !Array.isArray(manifest.entries) ||
    manifest.orderSummary?.status !== 'COMPLETED' ||
    manifest.receiptPolicy?.included !== false ||
    manifest.retentionPolicy?.startsAfterConfirmedDownload !== true ||
    manifest.retentionPolicy.hours !== 48
  ) {
    throw new Error('ARCHIVE_INVALID_MANIFEST');
  }
  const paths = new Set<string>();
  for (const entry of manifest.entries) {
    assertSafeArchivePath(entry.path);
    const normalized = entry.path.toLowerCase();
    if (
      paths.has(normalized) ||
      !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      !Number.isSafeInteger(entry.sizeBytes) ||
      entry.sizeBytes < 0
    ) {
      throw new Error('ARCHIVE_INVALID_MANIFEST');
    }
    paths.add(normalized);
  }
  return manifest;
}

export function parseArchiveSnapshot(value: unknown): ArchiveSourceSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('ARCHIVE_INVALID_SOURCE_SNAPSHOT');
  }
  const snapshot = value as unknown as ArchiveSourceSnapshot;
  if (
    !Number.isSafeInteger(snapshot.schemaVersion) ||
    typeof snapshot.orderId !== 'string' ||
    typeof snapshot.orderPublicId !== 'string' ||
    snapshot.orderStatus !== 'COMPLETED' ||
    typeof snapshot.compilerVersion !== 'string' ||
    !Array.isArray(snapshot.entries) ||
    snapshot.receiptIncluded !== false
  ) {
    throw new Error('ARCHIVE_INVALID_SOURCE_SNAPSHOT');
  }
  validateSourceEntries(snapshot.entries);
  return snapshot;
}
