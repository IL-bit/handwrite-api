import { jest } from '@jest/globals';
import { ConflictException } from '@nestjs/common';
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

  describe('archive after NC generation', () => {
    function workerFor(
      orders: object[],
      ensureFinalArchive: (orderId: string) => Promise<object>,
    ) {
      const prisma = {
        order: {
          findMany: jest
            .fn<(args: unknown) => Promise<object[]>>()
            .mockResolvedValue(orders),
        },
      } as unknown as PrismaService;
      const archives = {
        ensureFinalArchive: jest.fn(ensureFinalArchive),
      };
      const worker = new ArchiveWorkerService(
        prisma,
        archives as unknown as ArchiveApplicationService,
        {} as ArchiveGeneratorService,
        {} as StoragePort,
        {} as ConfigService<EnvironmentVariables, true>,
      );
      const run = () =>
        (
          worker as unknown as {
            archiveOrdersWithNewNc: () => Promise<boolean>;
          }
        ).archiveOrdersWithNewNc();
      return { run, archives };
    }
    const ncAt = new Date('2026-12-17T10:00:00.000Z');
    const job = { artifacts: [{ createdAt: ncAt }] };

    it('queues the ZIP as soon as NC files exist and no archive was built', async () => {
      const { run, archives } = workerFor(
        [{ id: 'order-1', archives: [], productionJobs: [job] }],
        () => Promise.resolve({ createdAt: new Date('2026-12-17T10:00:05Z') }),
      );
      await expect(run()).resolves.toBe(true);
      expect(archives.ensureFinalArchive).toHaveBeenCalledWith('order-1');
    });

    it('rebuilds the ZIP when NC files were generated again', async () => {
      const { run, archives } = workerFor(
        [
          {
            id: 'order-1',
            archives: [{ createdAt: new Date('2026-12-17T09:00:00Z') }],
            productionJobs: [job],
          },
        ],
        () => Promise.resolve({ createdAt: new Date('2026-12-17T10:00:05Z') }),
      );
      await expect(run()).resolves.toBe(true);
      expect(archives.ensureFinalArchive).toHaveBeenCalledTimes(1);
    });

    it('does not touch an order whose archive already has the latest NC', async () => {
      const { run, archives } = workerFor(
        [
          {
            id: 'order-1',
            archives: [{ createdAt: new Date('2026-12-17T10:00:05Z') }],
            productionJobs: [job],
          },
        ],
        () => Promise.resolve({}),
      );
      await expect(run()).resolves.toBe(false);
      expect(archives.ensureFinalArchive).not.toHaveBeenCalled();
    });

    it('waits while another production job of the order has no NC yet', async () => {
      const { run, archives } = workerFor(
        [
          { id: 'order-1', archives: [], productionJobs: [job] },
          { id: 'order-2', archives: [], productionJobs: [job] },
        ],
        (orderId) =>
          orderId === 'order-1'
            ? Promise.reject(new ConflictException('not all NC'))
            : Promise.resolve({ createdAt: new Date('2026-12-17T10:00:05Z') }),
      );
      await expect(run()).resolves.toBe(true);
      expect(archives.ensureFinalArchive).toHaveBeenCalledWith('order-2');
    });
  });
});
