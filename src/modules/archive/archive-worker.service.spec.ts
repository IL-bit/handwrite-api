import { jest } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { StoragePort } from '../storage/storage.port.js';
import type { ArchiveApplicationService } from './archive-application.service.js';
import type { ArchiveGeneratorService } from './archive-generator.service.js';
import { ArchiveWorkerService } from './archive-worker.service.js';

describe('ArchiveWorkerService', () => {
  it('tells every administrator that the order ZIP is ready', async () => {
    const notification = jest
      .fn<(args: unknown) => Promise<object>>()
      .mockResolvedValue({});
    const prisma = {
      archive: {
        updateMany: jest
          .fn<(args: unknown) => Promise<{ count: number }>>()
          .mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest
          .fn<(args: unknown) => Promise<object>>()
          .mockResolvedValue({
            id: 'archive-1',
            version: 2,
            order: { publicId: 'ORD-7' },
          }),
      },
      user: {
        findMany: jest
          .fn<(args: unknown) => Promise<{ id: string }[]>>()
          .mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }]),
      },
      botNotification: { upsert: notification },
    } as unknown as PrismaService;
    const generator = {
      generate: jest
        .fn<(archive: unknown) => Promise<object>>()
        .mockResolvedValue({
          storageKey: 'archives/a.zip',
          sha256: 'f'.repeat(64),
          sizeBytes: 2_097_152,
          entryCount: 5,
          manifestChecksum: 'e'.repeat(64),
        }),
    } as unknown as ArchiveGeneratorService;
    const worker = new ArchiveWorkerService(
      prisma,
      {} as ArchiveApplicationService,
      generator,
      {} as StoragePort,
      {} as ConfigService<EnvironmentVariables, true>,
    );

    await (
      worker as unknown as { generate: (id: string) => Promise<void> }
    ).generate('archive-1');

    expect(notification).toHaveBeenCalledTimes(2);
    expect(notification).toHaveBeenCalledWith({
      where: { idempotencyKey: 'archive-ready:archive-1:admin-1' },
      create: {
        userId: 'admin-1',
        type: 'ARCHIVE_READY',
        idempotencyKey: 'archive-ready:archive-1:admin-1',
        payload: {
          archiveId: 'archive-1',
          orderPublicId: 'ORD-7',
          version: 2,
          sizeBytes: 2_097_152,
        },
      },
      update: {},
    });
  });
});
