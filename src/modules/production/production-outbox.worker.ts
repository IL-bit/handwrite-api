import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ProductionApplicationService } from './production-application.service.js';

const POLL_INTERVAL_MS = 2_000;

@Injectable()
export class ProductionOutboxWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ProductionOutboxWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly production: ProductionApplicationService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('PRODUCTION_WORKER_ENABLED', { infer: true })) return;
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
          eventType: {
            in: ['payment.confirmed.v1', 'order.production-hold-released.v1'],
          },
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
        const payload = message.payload;
        const orderId =
          typeof payload === 'object' &&
          payload !== null &&
          !Array.isArray(payload) &&
          typeof payload.orderId === 'string'
            ? payload.orderId
            : null;
        if (orderId === null) throw new Error('INVALID_PAYMENT_EVENT');
        const order = await this.prisma.order.findUnique({
          where: { id: orderId },
          select: { status: true, paymentHold: true },
        });
        if (order?.status === 'PAID' && !order.paymentHold) {
          await this.production.ensureInitialForPaidOrder(orderId);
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
    } catch {
      this.logger.warn(
        { errorCode: 'PRODUCTION_OUTBOX_FAILED' },
        'Production outbox iteration failed',
      );
    }
  }
}
