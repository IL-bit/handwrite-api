import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { PrismaService } from '../database/prisma.service.js';
import { MemoryStorageAdapter } from '../modules/storage/adapters/memory-storage.adapter.js';
import { StorageReconciliationService } from './storage-reconciliation.service.js';

describe('StorageReconciliationService', () => {
  it('reports missing references and hashed orphan keys without deleting', async () => {
    const body = Buffer.from('docx');
    const expected = {
      id: 'present',
      storageKey: 'orders/1/source/present.docx',
      sha256: createHash('sha256').update(body).digest('hex'),
      sizeBytes: BigInt(body.length),
    };
    const missing = {
      ...expected,
      id: 'missing',
      storageKey: 'orders/1/source/missing.docx',
    };
    const prisma = {
      orderFile: { findMany: () => Promise.resolve([expected, missing]) },
      compilationArtifact: { findMany: () => Promise.resolve([]) },
      productionArtifact: { findMany: () => Promise.resolve([]) },
      $queryRaw: () => Promise.resolve([]),
    } as unknown as PrismaService;
    const storage = new MemoryStorageAdapter();
    await storage.put(
      Readable.from(body),
      expected.storageKey,
      'application/test',
      body.length,
    );
    const orphan = 'orders/2/source/orphan.docx';
    await storage.put(Readable.from('x'), orphan, 'application/test', 1);

    const result = await new StorageReconciliationService(
      prisma,
      storage,
    ).dryRun();

    expect(result).toEqual({
      checkedReferences: 2,
      checkedObjects: 2,
      missing: ['order-file:missing'],
      sizeMismatch: [],
      checksumMismatch: [],
      unreadable: [],
      orphanKeyHashes: [createHash('sha256').update(orphan).digest('hex')],
    });
    await expect(storage.stat(orphan)).resolves.not.toBeNull();
  });
});
