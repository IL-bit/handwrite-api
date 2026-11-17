import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { CompilationApplicationService } from '../compiler/compilation-application.service.js';
import { parsePlotterProfileConfiguration } from './plotter-profile.validation.js';
import { ProductionApplicationService } from './production-application.service.js';
import { ProductionCompilerService } from './production-compiler.service.js';
import {
  isPreconditionFailure,
  productionErrorCode,
  productionErrorDetail,
} from './production-errors.js';
import { describePageShifts } from './page-fit.js';
import {
  describeWorkerError,
  WorkerFailureThrottle,
} from '../../common/errors/worker-error.js';

const POLL_INTERVAL_MS = 2_000;

export const PRODUCTION_OUTBOX_EVENTS = [
  'payment.confirmed.v1',
  'order.production-hold-released.v1',
  'production.job-queued.v1',
  'compilation.completed.v1',
] as const;

function readString(payload: Prisma.JsonValue, key: string): string | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload))
    return null;
  const value = payload[key];
  return typeof value === 'string' ? value : null;
}

@Injectable()
export class ProductionOutboxWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ProductionOutboxWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly failureThrottle = new WorkerFailureThrottle();

  constructor(
    private readonly prisma: PrismaService,
    private readonly production: ProductionApplicationService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @Optional() private readonly compilations?: CompilationApplicationService,
    @Optional() private readonly productionCompiler?: ProductionCompilerService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('PRODUCTION_WORKER_ENABLED', { infer: true })) {
      this.logger.warn(
        { errorCode: 'PRODUCTION_WORKER_DISABLED' },
        'Production outbox worker is disabled (PRODUCTION_WORKER_ENABLED=false)',
      );
      return;
    }
    this.logger.log('Production outbox worker started');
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
      const message = await this.prisma.outboxMessage.findFirst({
        where: {
          eventType: { in: [...PRODUCTION_OUTBOX_EVENTS] },
          processedAt: null,
          attempts: { lt: 10 },
          availableAt: { lte: new Date() },
        },
        orderBy: { createdAt: 'asc' },
      });
      if (message === null) {
        await this.reconcileOne();
        return;
      }
      try {
        const orderId = readString(message.payload, 'orderId');
        if (orderId === null) throw new Error('INVALID_PRODUCTION_EVENT');
        if (message.eventType === 'production.job-queued.v1') {
          await this.handleJobQueued(
            orderId,
            readString(message.payload, 'productionJobId'),
          );
        } else if (message.eventType === 'compilation.completed.v1') {
          await this.handleCompilationCompleted(
            orderId,
            readString(message.payload, 'compilationId'),
          );
        } else {
          const order = await this.prisma.order.findUnique({
            where: { id: orderId },
            select: { status: true, paymentHold: true },
          });
          if (order?.status === 'PAID' && !order.paymentHold) {
            await this.production.ensureInitialForPaidOrder(orderId);
          }
        }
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
            lastErrorCode:
              error instanceof Error && /^[A-Z0-9_]{1,64}$/.test(error.message)
                ? error.message
                : 'PRODUCTION_OUTBOX_FAILED',
            availableAt: new Date(Date.now() + 10_000),
          },
        });
        throw error;
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * production.job-queued.v1 → automatic compilation + admin notification.
   * Precondition failures are recorded on the job and reported once; only
   * transient errors are retried by the outbox.
   */
  private async handleJobQueued(
    orderId: string,
    jobId: string | null,
  ): Promise<void> {
    if (jobId === null) throw new Error('INVALID_PRODUCTION_EVENT');
    const job = await this.prisma.productionJob.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        status: true,
        compilationId: true,
        order: { select: { publicId: true } },
      },
    });
    if (job === null || job.status !== 'QUEUED' || job.compilationId !== null) {
      return;
    }
    let compilationStatus: 'STARTED' | 'FAILED' | 'DISABLED' = 'DISABLED';
    let errorCode: string | null = null;
    let errorDetail: string | null = null;
    if (this.compilations !== undefined) {
      try {
        await this.compilations.startCompilationForSystem(
          orderId,
          `auto-compile:${job.id}`,
        );
        compilationStatus = 'STARTED';
      } catch (error) {
        if (!isPreconditionFailure(error)) throw error;
        compilationStatus = 'FAILED';
        errorCode = productionErrorCode(error);
        errorDetail = productionErrorDetail(error);
        await this.prisma.productionJob.updateMany({
          where: { id: job.id, status: 'QUEUED' },
          data: { failureCode: errorCode, failureReason: errorDetail },
        });
      }
    }
    await this.notifyAdmin(
      `production-job-queued:${job.id}`,
      'PRODUCTION_JOB_QUEUED',
      {
        productionJobId: job.id,
        orderPublicId: job.order.publicId,
        compilation: compilationStatus,
        errorCode,
        errorDetail,
      },
    );
  }

  /**
   * compilation.completed.v1 → "compilation ready" notification and, behind
   * PRODUCTION_AUTO_NC_ENABLED, NC generation when exactly one VERIFIED
   * profile supports the order media. Printing is never started here.
   */
  private async handleCompilationCompleted(
    orderId: string,
    compilationId: string | null,
  ): Promise<void> {
    if (compilationId === null) throw new Error('INVALID_PRODUCTION_EVENT');
    const job = await this.prisma.productionJob.findFirst({
      where: { orderId, status: 'QUEUED' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        failureCode: true,
        order: {
          select: {
            publicId: true,
            mediaType: true,
            selectedMediaType: { select: { code: true } },
          },
        },
      },
    });
    if (job === null) return;
    if (job.failureCode !== null) {
      // A compilation precondition failure was advisory; it is resolved now.
      await this.prisma.productionJob.updateMany({
        where: { id: job.id, status: 'QUEUED' },
        data: { failureCode: null, failureReason: null },
      });
    }
    let autoNc: 'DISABLED' | 'GENERATED' | 'SKIPPED' | 'FAILED' = 'DISABLED';
    let errorCode: string | null = null;
    let errorDetail: string | null = null;
    let pageShiftNotes: string[] = [];
    if (
      this.config.get('PRODUCTION_AUTO_NC_ENABLED', { infer: true }) === true &&
      this.productionCompiler !== undefined
    ) {
      const mediaCode =
        job.order.selectedMediaType?.code ?? job.order.mediaType ?? null;
      const profiles = await this.prisma.plotterProfile.findMany({
        where: { status: 'VERIFIED' },
        select: { id: true, configuration: true },
      });
      const candidates = profiles.filter((profile) => {
        try {
          return parsePlotterProfileConfiguration(
            profile.configuration,
          ).supportedMediaPlacements.some(
            (placement) =>
              placement.mediaTypeCode === mediaCode && placement.isVerified,
          );
        } catch {
          return false;
        }
      });
      const admin = await this.prisma.user.findFirst({
        where: { role: 'ADMIN', isBlocked: false },
        orderBy: { createdAt: 'asc' },
      });
      if (candidates.length !== 1 || admin === null) {
        autoNc = 'SKIPPED';
        errorCode =
          admin === null
            ? 'ADMIN_USER_REQUIRED'
            : candidates.length === 0
              ? 'NO_MATCHING_VERIFIED_PROFILE'
              : 'MULTIPLE_MATCHING_PROFILES';
      } else {
        try {
          const generated = await this.productionCompiler.generate(
            admin,
            job.id,
            compilationId,
            candidates[0]!.id,
            { automatic: true },
          );
          autoNc = 'GENERATED';
          pageShiftNotes = describePageShifts(generated.pageShifts);
        } catch (error) {
          autoNc = 'FAILED';
          errorCode = productionErrorCode(error);
          errorDetail = productionErrorDetail(error);
          // generate() marks the job FAILED once it claimed it; a failure
          // before the claim leaves it QUEUED — record why on the job so the
          // admin sees the reason on the «Производство» screen.
          await this.prisma.productionJob.updateMany({
            where: { id: job.id, status: 'QUEUED' },
            data: { failureCode: errorCode, failureReason: errorDetail },
          });
        }
      }
    }
    await this.notifyAdmin(
      `production-compilation-ready:${compilationId}`,
      'PRODUCTION_COMPILATION_READY',
      {
        productionJobId: job.id,
        orderPublicId: job.order.publicId,
        compilationId,
        autoNc,
        errorCode,
        errorDetail,
        ...(pageShiftNotes.length > 0 ? { pageShiftNotes } : {}),
      },
    );
  }

  private async notifyAdmin(
    idempotencyKey: string,
    type: string,
    payload: Prisma.InputJsonObject,
  ): Promise<void> {
    // Every active administrator is notified: production problems must not
    // depend on which admin happens to be the oldest account.
    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN', isBlocked: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    for (const admin of admins) {
      const key = `${idempotencyKey}:${admin.id}`;
      await this.prisma.botNotification.upsert({
        where: { idempotencyKey: key },
        create: { userId: admin.id, type, idempotencyKey: key, payload },
        update: {},
      });
    }
  }

  private async reconcileOne(): Promise<void> {
    const order = await this.prisma.order.findFirst({
      where: {
        status: 'PAID',
        paymentHold: false,
        productionHoldReason: null,
        productionJobs: { none: { kind: 'INITIAL' } },
      },
      orderBy: { updatedAt: 'asc' },
      select: { id: true },
    });
    if (order !== null) {
      await this.production.ensureInitialForPaidOrder(order.id);
    }
  }

  private async runSafely(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      const details = describeWorkerError(error);
      const suppressed = this.failureThrottle.shouldLog(details.errorMessage);
      if (suppressed === null) return;
      this.logger.warn(
        {
          errorCode: 'PRODUCTION_OUTBOX_FAILED',
          ...details,
          ...(suppressed > 0 ? { suppressedRepeats: suppressed } : {}),
        },
        'Production outbox iteration failed',
      );
    }
  }
}
