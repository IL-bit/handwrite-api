import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  STORAGE_PORT,
  type StoragePort,
} from '../modules/storage/storage.port.js';

interface StoredReference {
  ref: string;
  storageKey: string;
  sha256: string;
  sizeBytes: bigint;
}

interface ArchiveReferenceRow {
  id: string;
  storageKey: string;
  sha256: string;
  sizeBytes: bigint;
}

export interface StorageReconciliationResult {
  checkedReferences: number;
  checkedObjects: number;
  missing: string[];
  sizeMismatch: string[];
  checksumMismatch: string[];
  unreadable: string[];
  orphanKeyHashes: string[];
}

@Injectable()
export class StorageReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  async dryRun(): Promise<StorageReconciliationResult> {
    const references = await this.loadReferences();
    const expectedKeys = new Set(
      references.map(({ storageKey }) => storageKey),
    );
    const result: StorageReconciliationResult = {
      checkedReferences: references.length,
      checkedObjects: 0,
      missing: [],
      sizeMismatch: [],
      checksumMismatch: [],
      unreadable: [],
      orphanKeyHashes: [],
    };

    for (const reference of references) {
      try {
        const stat = await this.storage.stat(reference.storageKey);
        if (stat === null) {
          result.missing.push(reference.ref);
          continue;
        }
        if (BigInt(stat.size) !== reference.sizeBytes) {
          result.sizeMismatch.push(reference.ref);
          continue;
        }
        const hash = createHash('sha256');
        for await (const chunk of await this.storage.openReadStream(
          reference.storageKey,
        )) {
          hash.update(Buffer.from(chunk as Uint8Array));
        }
        if (hash.digest('hex') !== reference.sha256) {
          result.checksumMismatch.push(reference.ref);
        }
      } catch {
        result.unreadable.push(reference.ref);
      }
    }

    for await (const key of this.storage.listKeys()) {
      result.checkedObjects += 1;
      if (!expectedKeys.has(key)) {
        result.orphanKeyHashes.push(
          createHash('sha256').update(key).digest('hex'),
        );
      }
    }
    return result;
  }

  private async loadReferences(): Promise<StoredReference[]> {
    const [files, compilationArtifacts, productionArtifacts, archives] =
      await Promise.all([
        this.prisma.orderFile.findMany({
          where: { deletedAt: null },
          select: { id: true, storageKey: true, sha256: true, sizeBytes: true },
        }),
        this.prisma.compilationArtifact.findMany({
          select: { id: true, storageKey: true, sha256: true, sizeBytes: true },
        }),
        this.prisma.productionArtifact.findMany({
          select: { id: true, storageKey: true, sha256: true, sizeBytes: true },
        }),
        this.prisma.$queryRaw<ArchiveReferenceRow[]>(Prisma.sql`
          SELECT "id", "storage_key" AS "storageKey", "sha256", "size_bytes" AS "sizeBytes"
          FROM "archives"
          WHERE "storage_key" IS NOT NULL
            AND "sha256" IS NOT NULL
            AND "size_bytes" IS NOT NULL
            AND "status" <> 'DELETED'
        `),
      ]);

    return [
      ...files.map((value) => ({ ...value, ref: `order-file:${value.id}` })),
      ...compilationArtifacts.map((value) => ({
        ...value,
        ref: `compilation-artifact:${value.id}`,
      })),
      ...productionArtifacts.map((value) => ({
        ...value,
        ref: `production-artifact:${value.id}`,
      })),
      ...archives.map((value) => ({ ...value, ref: `archive:${value.id}` })),
    ];
  }
}
