export const ARCHIVE_SCHEMA_VERSION = 2;
export const ARCHIVE_GENERATOR_VERSION = '1.1.0';

export type ArchiveEntryKind = 'SOURCE_DOCX' | 'NC' | 'PRODUCTION_MANIFEST';

export interface ArchiveSourceEntry {
  id: string;
  path: string;
  kind: ArchiveEntryKind;
  sha256: string;
  sizeBytes: number;
  pageNumber: number | null;
  toolCode: string | null;
}

export interface ArchiveSourceSnapshot {
  schemaVersion: number;
  generatorVersion: string;
  orderId: string;
  orderPublicId: string;
  orderVersion: number;
  orderStatus: 'COMPLETED';
  compilationId: string;
  compilerVersion: string;
  productionJobIds: string[];
  plotterProfileVersions: number[];
  paymentConfirmed: boolean;
  receiptIncluded: false;
  entries: ArchiveSourceEntry[];
  events: Array<{
    type: string;
    actorKind: string;
    createdAt: string;
  }>;
  warnings: string[];
}

export interface ArchiveManifestEntry {
  path: string;
  kind: ArchiveEntryKind | 'REPORT';
  pageNumber: number | null;
  toolCode: string | null;
  sizeBytes: number;
  sha256: string;
  sensitive: boolean;
}

export interface ArchiveManifest {
  schemaVersion: number;
  archive: { id: string; version: number };
  orderPublicId: string;
  generatedAt: string;
  sourceSnapshotChecksum: string;
  versions: {
    compiler: string;
    generator: string;
    plotterProfiles: number[];
  };
  entries: ArchiveManifestEntry[];
  orderSummary: {
    version: number;
    status: 'COMPLETED';
    paymentConfirmed: boolean;
  };
  productionSummary: { jobCount: number; ncEntryCount: number };
  retentionPolicy: {
    startsAfterConfirmedDownload: true;
    hours: number;
  };
  receiptPolicy: { included: false; reason: string };
  warnings: string[];
}

export interface GeneratedArchive {
  storageKey: string;
  sha256: string;
  sizeBytes: number;
  entryCount: number;
  manifestChecksum: string;
}
