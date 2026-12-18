import { PassThrough, type Readable } from 'node:stream';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  ArchiveDownloadStatus,
  ArchiveJobStatus,
  ArchiveJobType,
  ArchiveStatus,
  OrderFileStatus,
  OrderFileType,
  OrderStatus,
  ProductionArtifactKind,
  ProductionJobStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { canonicalJson, sha256 } from './archive-content.js';
import {
  ARCHIVE_GENERATOR_VERSION,
  ARCHIVE_SCHEMA_VERSION,
  type ArchiveSourceEntry,
  type ArchiveSourceSnapshot,
} from './archive.types.js';
import { calculateDeleteAfter } from './archive-retention.js';

function isConcurrentWrite(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'P2002' || error.code === 'P2034')
  );
}

@Injectable()
export class ArchiveApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  list(admin: User) {
    this.assertAdmin(admin);
    return this.prisma.archive.findMany({
      where: {
        status: {
          in: [
            ArchiveStatus.READY,
            ArchiveStatus.DOWNLOADED,
            ArchiveStatus.DELETE_SCHEDULED,
            ArchiveStatus.DELETE_FAILED,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        order: { select: { id: true, publicId: true } },
        version: true,
        status: true,
        sha256: true,
        sizeBytes: true,
        entryCount: true,
        deleteAfter: true,
      },
    });
  }

  async ensureFinalArchive(orderId: string) {
    const snapshot = await this.buildSnapshot(orderId);
    const checksum = sha256(canonicalJson(snapshot));
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const existing = await transaction.archive.findFirst({
            where: { orderId, sourceSnapshotChecksum: checksum },
            orderBy: { version: 'desc' },
          });
          if (existing !== null) return existing;
          const latest = await transaction.archive.findFirst({
            where: { orderId },
            orderBy: { version: 'desc' },
          });
          const archive = await transaction.archive.create({
            data: {
              orderId,
              version: (latest?.version ?? 0) + 1,
              sourceSnapshot: snapshot as unknown as Prisma.InputJsonValue,
              sourceSnapshotChecksum: checksum,
            },
          });
          await transaction.archiveJob.create({
            data: {
              archiveId: archive.id,
              type: ArchiveJobType.GENERATE,
              idempotencyKey: `final:${orderId}:${checksum}`,
            },
          });
          await transaction.archive.updateMany({
            where: {
              orderId,
              id: { not: archive.id },
              status: ArchiveStatus.READY,
              firstDownloadedAt: null,
            },
            data: { status: ArchiveStatus.SUPERSEDED },
          });
          return archive;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (isConcurrentWrite(error)) {
        const existing = await this.prisma.archive.findFirst({
          where: { orderId, sourceSnapshotChecksum: checksum },
          orderBy: { version: 'desc' },
        });
        if (existing !== null) return existing;
      }
      throw error;
    }
  }

  async regenerate(admin: User, orderId: string, reason: string) {
    this.assertAdmin(admin);
    const normalized = reason.trim();
    if (normalized.length === 0 || normalized.length > 500) {
      throw new ConflictException('Regeneration reason is required');
    }
    const snapshot = await this.buildSnapshot(orderId);
    const checksum = sha256(canonicalJson(snapshot));
    return this.prisma.$transaction(async (transaction) => {
      const latest = await transaction.archive.findFirst({
        where: { orderId },
        orderBy: { version: 'desc' },
      });
      const archive = await transaction.archive.create({
        data: {
          orderId,
          version: (latest?.version ?? 0) + 1,
          sourceSnapshot: snapshot as unknown as Prisma.InputJsonValue,
          sourceSnapshotChecksum: checksum,
        },
      });
      await transaction.archiveJob.create({
        data: {
          archiveId: archive.id,
          type: ArchiveJobType.GENERATE,
          idempotencyKey: `archive:regenerate:${archive.id}`,
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'REGENERATE_ARCHIVE',
          entityType: 'Archive',
          entityId: archive.id,
          metadata: { orderId, reason: normalized },
        },
      });
      return archive;
    });
  }

  async startDownload(admin: User, archiveId: string, requestId: string) {
    this.assertAdmin(admin);
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(requestId)) {
      throw new ConflictException('Invalid request ID');
    }
    const archive = await this.prisma.archive.findUnique({
      where: { id: archiveId },
      include: { order: { select: { publicId: true } } },
    });
    if (
      archive === null ||
      archive.storageKey === null ||
      archive.sha256 === null ||
      archive.sizeBytes === null ||
      (archive.status !== ArchiveStatus.READY &&
        archive.status !== ArchiveStatus.DOWNLOADED &&
        archive.status !== ArchiveStatus.DELETE_SCHEDULED)
    ) {
      throw new NotFoundException('Downloadable archive not found');
    }
    const download = await this.prisma.$transaction(async (transaction) => {
      const existing = await transaction.archiveDownload.findUnique({
        where: { requestId },
      });
      if (existing !== null) {
        if (
          existing.requestedByUserId !== admin.id ||
          existing.archiveId !== archiveId
        ) {
          throw new ForbiddenException('Download request access denied');
        }
        if (existing.status !== ArchiveDownloadStatus.STARTED) {
          throw new ConflictException(
            'Use a new request ID for another download',
          );
        }
        return existing;
      }
      const created = await transaction.archiveDownload.create({
        data: { archiveId, requestedByUserId: admin.id, requestId },
      });
      const locked = await transaction.archive.updateMany({
        where: {
          id: archiveId,
          versionLock: archive.versionLock,
          status: {
            in: [
              ArchiveStatus.READY,
              ArchiveStatus.DOWNLOADED,
              ArchiveStatus.DELETE_SCHEDULED,
            ],
          },
        },
        data: {
          ...(archive.firstDownloadStartedAt === null
            ? { firstDownloadStartedAt: created.startedAt }
            : {}),
          versionLock: { increment: 1 },
        },
      });
      if (locked.count !== 1) {
        throw new ConflictException('Archive download state changed');
      }
      return created;
    });
    let source: Readable;
    try {
      source = await this.storage.openReadStream(archive.storageKey);
    } catch (error) {
      await this.markStreamFailed(download.id);
      throw error;
    }
    const stream = new PassThrough();
    const timeout = setTimeout(
      () => {
        source.destroy(new Error('ARCHIVE_DOWNLOAD_TIMEOUT'));
      },
      this.config.get('ARCHIVE_DOWNLOAD_TIMEOUT_MS', { infer: true }),
    );
    timeout.unref();
    let completed = false;
    source.once('end', () => {
      clearTimeout(timeout);
      completed = true;
      void this.markStreamCompleted(download.id);
    });
    source.once('error', (error) => {
      clearTimeout(timeout);
      stream.destroy(error);
      void this.markStreamFailed(download.id);
    });
    stream.once('error', () => void this.markStreamFailed(download.id));
    stream.once('close', () => {
      clearTimeout(timeout);
      if (!completed) void this.markStreamFailed(download.id);
    });
    source.pipe(stream);
    return {
      download,
      stream: stream as Readable,
      fileName: `ORDER-${archive.order.publicId}-v${archive.version}.zip`,
      sizeBytes: Number(archive.sizeBytes),
      sha256: archive.sha256,
    };
  }

  async confirmDownload(admin: User, downloadId: string) {
    this.assertAdmin(admin);
    const retentionMs =
      this.config.get('ARCHIVE_RETENTION_AFTER_DOWNLOAD_HOURS', {
        infer: true,
      }) * 3_600_000;
    return this.prisma.$transaction(async (transaction) => {
      const download = await transaction.archiveDownload.findUnique({
        where: { id: downloadId },
        include: { archive: true },
      });
      if (download === null) throw new NotFoundException('Download not found');
      if (download.requestedByUserId !== admin.id) {
        throw new ForbiddenException('Download confirmation access denied');
      }
      if (download.status === ArchiveDownloadStatus.CONFIRMED) {
        return download.archive;
      }
      if (download.status !== ArchiveDownloadStatus.STREAM_COMPLETED) {
        throw new ConflictException('Completed stream is required');
      }
      const confirmedAt = new Date();
      await transaction.archiveDownload.update({
        where: { id: download.id },
        data: { status: ArchiveDownloadStatus.CONFIRMED, confirmedAt },
      });
      if (download.archive.firstDownloadedAt === null) {
        const deleteAfter = calculateDeleteAfter(
          confirmedAt,
          retentionMs / 3_600_000,
        );
        await transaction.archive.update({
          where: { id: download.archiveId },
          data: {
            status: ArchiveStatus.DELETE_SCHEDULED,
            firstDownloadedAt: confirmedAt,
            deleteAfter,
            versionLock: { increment: 1 },
          },
        });
        await transaction.archiveJob.create({
          data: {
            archiveId: download.archiveId,
            type: ArchiveJobType.DELETE,
            status: ArchiveJobStatus.PENDING,
            availableAt: deleteAfter,
            idempotencyKey: `archive:delete:${download.archiveId}`,
          },
        });
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'CONFIRM_ARCHIVE_DOWNLOAD',
            entityType: 'Archive',
            entityId: download.archiveId,
            metadata: { downloadId, deleteAfter: deleteAfter.toISOString() },
          },
        });
      }
      return transaction.archive.findUniqueOrThrow({
        where: { id: download.archiveId },
      });
    });
  }

  private async markStreamCompleted(downloadId: string): Promise<void> {
    await this.prisma.archiveDownload.updateMany({
      where: { id: downloadId, status: ArchiveDownloadStatus.STARTED },
      data: {
        status: ArchiveDownloadStatus.STREAM_COMPLETED,
        streamCompletedAt: new Date(),
      },
    });
  }

  private async markStreamFailed(downloadId: string): Promise<void> {
    await this.prisma.archiveDownload.updateMany({
      where: { id: downloadId, status: ArchiveDownloadStatus.STARTED },
      data: {
        status: ArchiveDownloadStatus.FAILED,
        failureCode: 'ARCHIVE_STREAM_FAILED',
      },
    });
  }

  /**
   * The archive is built as soon as NC files exist for every mandatory
   * production job of the order: source DOCX + all NC files + production
   * manifest are zipped together. Only content goes into the snapshot (no
   * order status/version), so later order transitions (printing, delivery,
   * completion) do not produce a second, identical archive.
   */
  private async buildSnapshot(orderId: string): Promise<ArchiveSourceSnapshot> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        files: {
          where: {
            type: OrderFileType.SOURCE_DOCX,
            status: OrderFileStatus.READY,
            isCurrent: true,
          },
          take: 1,
        },
        invoices: { select: { status: true } },
        compilations: {
          where: { status: 'COMPLETED' },
          orderBy: { completedAt: 'desc' },
          take: 1,
        },
        productionJobs: {
          where: {
            isMandatory: true,
            status: { not: ProductionJobStatus.CANCELLED },
          },
          orderBy: { createdAt: 'asc' },
          include: {
            artifacts: {
              include: { tool: { select: { code: true } } },
              orderBy: [{ pageNumber: 'asc' }, { createdAt: 'asc' }],
            },
          },
        },
      },
    });
    const source = order?.files[0];
    const compilation = order?.compilations[0];
    if (
      order === null ||
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.EXPIRED ||
      order.paymentHold ||
      source === undefined ||
      compilation === undefined ||
      compilation.sourceFileId !== source.id
    ) {
      throw new ConflictException(
        'Paid order with a compiled DOCX is required',
      );
    }
    if (
      order.productionJobs.length === 0 ||
      order.productionJobs.some(
        (job) =>
          job.compilationId !== compilation.id ||
          !job.artifacts.some(
            (artifact) => artifact.kind === ProductionArtifactKind.NC,
          ) ||
          !job.artifacts.some(
            (artifact) => artifact.kind === ProductionArtifactKind.MANIFEST,
          ),
      )
    ) {
      throw new ConflictException(
        'NC files are required for every production job',
      );
    }
    const root = `ORDER-${order.publicId}`;
    const selectedNc = new Map<
      string,
      (typeof order.productionJobs)[number]['artifacts'][number]
    >();
    let productionManifest:
      (typeof order.productionJobs)[number]['artifacts'][number] | undefined;
    for (const job of order.productionJobs) {
      for (const artifact of job.artifacts) {
        if (artifact.kind === ProductionArtifactKind.MANIFEST) {
          productionManifest = artifact;
        } else if (artifact.pageNumber !== null && artifact.tool !== null) {
          selectedNc.set(
            `${artifact.pageNumber}:${artifact.tool.code}`,
            artifact,
          );
        }
      }
    }
    if (productionManifest === undefined || selectedNc.size === 0) {
      throw new ConflictException(
        'Validated production artifacts are required',
      );
    }
    const ncArtifacts = [...selectedNc.values()].sort(
      (left, right) =>
        (left.pageNumber ?? 0) - (right.pageNumber ?? 0) ||
        (left.tool?.code ?? '').localeCompare(right.tool?.code ?? ''),
    );
    const pageSequences = new Map<number, number>();
    const entries: ArchiveSourceEntry[] = [
      {
        id: source.id,
        path: `${root}/DOCX/source.docx`,
        kind: 'SOURCE_DOCX',
        sha256: source.sha256,
        sizeBytes: Number(source.sizeBytes),
        pageNumber: null,
        toolCode: null,
      },
      ...ncArtifacts.map((artifact) => {
        const pageNumber = artifact.pageNumber!;
        const sequence = (pageSequences.get(pageNumber) ?? 0) + 1;
        pageSequences.set(pageNumber, sequence);
        return {
          id: artifact.id,
          path: `${root}/NC/page-${String(pageNumber).padStart(3, '0')}/${String(sequence).padStart(2, '0')}-${(artifact.tool?.code ?? 'tool').replace(/[^A-Za-z0-9_-]/g, '-').toLowerCase()}.nc`,
          kind: 'NC' as const,
          sha256: artifact.sha256,
          sizeBytes: Number(artifact.sizeBytes),
          pageNumber,
          toolCode: artifact.tool?.code ?? null,
        };
      }),
      {
        id: productionManifest.id,
        path: `${root}/NC/production-manifest.json`,
        kind: 'PRODUCTION_MANIFEST',
        sha256: productionManifest.sha256,
        sizeBytes: Number(productionManifest.sizeBytes),
        pageNumber: null,
        toolCode: null,
      },
    ];
    return {
      schemaVersion: ARCHIVE_SCHEMA_VERSION,
      generatorVersion: ARCHIVE_GENERATOR_VERSION,
      orderId: order.id,
      orderPublicId: order.publicId,
      compilationId: compilation.id,
      compilerVersion: compilation.compilerVersion,
      productionJobIds: order.productionJobs.map((job) => job.id),
      plotterProfileVersions: order.productionJobs.flatMap((job) =>
        job.plotterProfileVersion === null ? [] : [job.plotterProfileVersion],
      ),
      paymentConfirmed: order.invoices.some(
        (invoice) => invoice.status === 'PAID',
      ),
      receiptIncluded: false,
      entries,
      warnings: [],
    };
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
