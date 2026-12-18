import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';
import {
  ArchiveDownloadStatus,
  ArchiveJobStatus,
  ArchiveJobType,
  ArchiveStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ArchiveApplicationService } from './archive-application.service.js';
import { ArchiveGeneratorService } from './archive-generator.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { ConflictException, Inject } from '@nestjs/common';

const POLL_INTERVAL_MS = 2_000;

function failureCode(error: unknown, fallback: string): string {
  if (error instanceof Error && /^[A-Z0-9_]{1,64}$/.test(error.message)) {
    return error.message;
  }
  return fallback;
}

@Injectable()
export class ArchiveWorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ArchiveWorkerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly archives: ArchiveApplicationService,
    private readonly generator: ArchiveGeneratorService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('ARCHIVE_WORKER_ENABLED', { infer: true })) return;
    this.timer = setInterval(() => void this.runSafely(), POLL_INTERVAL_MS);
    this.timer.unref();
    void this.runSafely();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (await this.processDeliveryEvent()) return;
      if (await this.archiveOrdersWithNewNc()) return;
      const staleBefore = new Date(Date.now() - 15 * 60_000);
      await this.prisma.archiveJob.updateMany({
        where: {
          status: ArchiveJobStatus.PROCESSING,
          attempts: { gte: 5 },
          lockedAt: { lt: staleBefore },
        },
        data: {
          status: ArchiveJobStatus.FAILED,
          lockedAt: null,
          lastErrorCode: 'ARCHIVE_JOB_LEASE_EXHAUSTED',
        },
      });
      const job = await this.prisma.archiveJob.findFirst({
        where: {
          attempts: { lt: 5 },
          availableAt: { lte: new Date() },
          OR: [
            { status: ArchiveJobStatus.PENDING },
            {
              status: ArchiveJobStatus.PROCESSING,
              lockedAt: { lt: staleBefore },
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
        include: { archive: true },
      });
      if (job === null) return;
      const claimed = await this.prisma.archiveJob.updateMany({
        where: {
          id: job.id,
          attempts: job.attempts,
          OR: [
            { status: ArchiveJobStatus.PENDING },
            {
              status: ArchiveJobStatus.PROCESSING,
              lockedAt: { lt: staleBefore },
            },
          ],
        },
        data: {
          status: ArchiveJobStatus.PROCESSING,
          lockedAt: new Date(),
          attempts: { increment: 1 },
        },
      });
      if (claimed.count !== 1) return;
      try {
        if (job.type === ArchiveJobType.GENERATE) {
          await this.generate(job.archive.id);
        } else {
          await this.delete(job.archive.id);
        }
        await this.prisma.archiveJob.update({
          where: { id: job.id },
          data: {
            status: ArchiveJobStatus.COMPLETED,
            lockedAt: null,
            lastErrorCode: null,
          },
        });
      } catch (error) {
        const code = failureCode(
          error,
          job.type === ArchiveJobType.GENERATE
            ? 'ARCHIVE_GENERATION_FAILED'
            : 'ARCHIVE_DELETE_FAILED',
        );
        const attempts = job.attempts + 1;
        await this.prisma.$transaction([
          this.prisma.archive.update({
            where: { id: job.archiveId },
            data: {
              status:
                job.type === ArchiveJobType.GENERATE
                  ? ArchiveStatus.FAILED
                  : ArchiveStatus.DELETE_FAILED,
              failureCode: code,
              versionLock: { increment: 1 },
            },
          }),
          this.prisma.archiveJob.update({
            where: { id: job.id },
            data: {
              status:
                attempts >= 5
                  ? ArchiveJobStatus.FAILED
                  : ArchiveJobStatus.PENDING,
              availableAt: new Date(Date.now() + 10_000 * 2 ** attempts),
              lockedAt: null,
              lastErrorCode: code,
            },
          }),
        ]);
        throw error;
      }
    } finally {
      this.running = false;
    }
  }

  private async generate(archiveId: string): Promise<void> {
    const claimed = await this.prisma.archive.updateMany({
      where: {
        id: archiveId,
        status: {
          in: [ArchiveStatus.QUEUED, ArchiveStatus.FAILED],
        },
      },
      data: {
        status: ArchiveStatus.GENERATING,
        failureCode: null,
        versionLock: { increment: 1 },
      },
    });
    if (claimed.count !== 1)
      throw new Error('ARCHIVE_GENERATION_STATE_CHANGED');
    const archive = await this.prisma.archive.findUniqueOrThrow({
      where: { id: archiveId },
      include: { order: { select: { publicId: true } } },
    });
    const result = await this.generator.generate(archive);
    const ready = await this.prisma.archive.updateMany({
      where: { id: archive.id, status: ArchiveStatus.GENERATING },
      data: {
        status: ArchiveStatus.READY,
        storageKey: result.storageKey,
        sha256: result.sha256,
        sizeBytes: BigInt(result.sizeBytes),
        entryCount: result.entryCount,
        manifestChecksum: result.manifestChecksum,
        generatedAt: new Date(),
        versionLock: { increment: 1 },
      },
    });
    if (ready.count !== 1) {
      await this.storage.delete(result.storageKey);
      throw new Error('ARCHIVE_GENERATION_STATE_CHANGED');
    }
    await this.notifyArchiveReady(
      archive.id,
      archive.order.publicId,
      archive.version,
      result.sizeBytes,
    );
  }

  /** Every active administrator learns that the order ZIP can be downloaded. */
  private async notifyArchiveReady(
    archiveId: string,
    orderPublicId: string,
    version: number,
    sizeBytes: number,
  ): Promise<void> {
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isBlocked: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    for (const admin of admins) {
      const key = `archive-ready:${archiveId}:${admin.id}`;
      await this.prisma.botNotification.upsert({
        where: { idempotencyKey: key },
        create: {
          userId: admin.id,
          type: 'ARCHIVE_READY',
          idempotencyKey: key,
          payload: { archiveId, orderPublicId, version, sizeBytes },
        },
        update: {},
      });
    }
  }

  private async delete(archiveId: string): Promise<void> {
    const archive = await this.prisma.archive.findUnique({
      where: { id: archiveId },
    });
    if (archive?.status === ArchiveStatus.DELETED) return;
    if (
      archive === null ||
      archive.storageKey === null ||
      archive.firstDownloadedAt === null ||
      archive.deleteAfter === null
    ) {
      throw new Error('ARCHIVE_NOT_DELETE_ELIGIBLE');
    }
    const claimed = await this.prisma.archive.updateMany({
      where: {
        id: archive.id,
        versionLock: archive.versionLock,
        status: {
          in: [ArchiveStatus.DELETE_SCHEDULED, ArchiveStatus.DELETE_FAILED],
        },
      },
      data: {
        status: ArchiveStatus.DELETING,
        versionLock: { increment: 1 },
      },
    });
    if (claimed.count !== 1) throw new Error('ARCHIVE_DELETE_STATE_CHANGED');
    if (archive.deleteAfter.getTime() > Date.now()) {
      await this.prisma.archiveJob.updateMany({
        where: {
          archiveId,
          type: ArchiveJobType.DELETE,
          status: ArchiveJobStatus.PROCESSING,
        },
        data: {
          status: ArchiveJobStatus.PENDING,
          availableAt: archive.deleteAfter,
          lockedAt: null,
        },
      });
      throw new Error('ARCHIVE_DELETE_TOO_EARLY');
    }
    const staleBefore = new Date(
      Date.now() -
        this.config.get('ARCHIVE_DOWNLOAD_TIMEOUT_MS', { infer: true }),
    );
    await this.prisma.archiveDownload.updateMany({
      where: {
        archiveId,
        status: ArchiveDownloadStatus.STARTED,
        startedAt: { lt: staleBefore },
      },
      data: {
        status: ArchiveDownloadStatus.ABORTED,
        failureCode: 'ARCHIVE_DOWNLOAD_TIMEOUT',
      },
    });
    const activeDownloads = await this.prisma.archiveDownload.count({
      where: { archiveId, status: ArchiveDownloadStatus.STARTED },
    });
    if (activeDownloads > 0) throw new Error('ARCHIVE_DOWNLOAD_ACTIVE');
    await this.storage.delete(archive.storageKey);
    if ((await this.storage.stat(archive.storageKey)) !== null) {
      throw new Error('ARCHIVE_DELETE_NOT_CONFIRMED');
    }
    await this.prisma.archive.update({
      where: { id: archive.id },
      data: {
        status: ArchiveStatus.DELETED,
        deletedAt: new Date(),
        failureCode: null,
        versionLock: { increment: 1 },
      },
    });
  }

  private async processDeliveryEvent(): Promise<boolean> {
    const message = await this.prisma.outboxMessage.findFirst({
      where: {
        eventType: 'delivery.confirmed.v1',
        processedAt: null,
        attempts: { lt: 10 },
        availableAt: { lte: new Date() },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (message === null) return false;
    const payload = message.payload;
    const orderId =
      typeof payload === 'object' &&
      payload !== null &&
      !Array.isArray(payload) &&
      typeof payload.orderId === 'string'
        ? payload.orderId
        : null;
    if (orderId === null) throw new Error('INVALID_DELIVERY_EVENT');
    try {
      // The archive is already built when NC files are generated; this only
      // makes sure nothing was missed. An order without NC is skipped.
      await this.archives.ensureFinalArchive(orderId).catch((error) => {
        if (!(error instanceof ConflictException)) throw error;
      });
      await this.prisma.outboxMessage.updateMany({
        where: { id: message.id, processedAt: null },
        data: {
          processedAt: new Date(),
          attempts: { increment: 1 },
          lastErrorCode: null,
        },
      });
    } catch (error) {
      await this.prisma.outboxMessage.updateMany({
        where: { id: message.id, processedAt: null },
        data: {
          attempts: { increment: 1 },
          availableAt: new Date(Date.now() + 10_000),
          lastErrorCode: failureCode(error, 'ARCHIVE_OUTBOX_FAILED'),
        },
      });
      throw error;
    }
    return true;
  }

  /**
   * Finds orders whose NC files were generated after their latest archive
   * (or that have no archive yet) and queues one ZIP with the DOCX, every NC
   * file and the production manifest. Orders whose jobs are not all
   * generated yet are skipped until the last job gets its NC files.
   */
  private async archiveOrdersWithNewNc(): Promise<boolean> {
    const orders = await this.prisma.order.findMany({
      where: {
        status: { notIn: ['CANCELLED', 'EXPIRED'] },
        productionJobs: {
          some: {
            isMandatory: true,
            status: { not: 'CANCELLED' },
            artifacts: { some: { kind: 'MANIFEST' } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        archives: {
          orderBy: { version: 'desc' },
          take: 1,
          select: { createdAt: true },
        },
        productionJobs: {
          where: { isMandatory: true, status: { not: 'CANCELLED' } },
          select: {
            artifacts: {
              where: { kind: 'MANIFEST' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { createdAt: true },
            },
          },
        },
      },
    });
    for (const order of orders) {
      const latestArchiveAt = order.archives[0]?.createdAt.getTime() ?? 0;
      const latestNcAt = Math.max(
        0,
        ...order.productionJobs.flatMap((job) =>
          job.artifacts.map((artifact) => artifact.createdAt.getTime()),
        ),
      );
      if (latestNcAt <= latestArchiveAt) continue;
      try {
        const archive = await this.archives.ensureFinalArchive(order.id);
        // An identical older archive is reused; it still counts as handled.
        if (archive.createdAt.getTime() >= latestNcAt) return true;
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
    return false;
  }

  private async runSafely(): Promise<void> {
    try {
      await this.runOnce();
    } catch {
      this.logger.warn(
        { errorCode: 'ARCHIVE_WORKER_FAILED' },
        'Archive worker iteration failed',
      );
    }
  }
}
