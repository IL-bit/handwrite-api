import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import {
  PaymentJobStatus,
  PaymentJobType,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { InvoicesService } from '../invoices/invoices.service.js';

const JOB_INTERVAL_MS = 2_000;
const JOB_LEASE_MS = 5 * 60 * 1000;
const MAX_JOB_ATTEMPTS = 5;

@Injectable()
export class PaymentsWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(PaymentsWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: InvoicesService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.runSafely(), JOB_INTERVAL_MS);
    this.timer.unref();
    void this.runSafely();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  async runOnce(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const staleBefore = new Date(now.getTime() - JOB_LEASE_MS);
      await this.prisma.paymentJob.updateMany({
        where: {
          status: PaymentJobStatus.PROCESSING,
          attempts: { gte: MAX_JOB_ATTEMPTS },
          lockedAt: { lt: staleBefore },
        },
        data: {
          status: PaymentJobStatus.FAILED,
          lockedAt: null,
          lastErrorCode: 'PAYMENT_JOB_LEASE_EXHAUSTED',
        },
      });
      const job = await this.prisma.paymentJob.findFirst({
        where: {
          type: PaymentJobType.EXPIRE_INVOICE,
          attempts: { lt: MAX_JOB_ATTEMPTS },
          availableAt: { lte: now },
          OR: [
            { status: PaymentJobStatus.PENDING },
            {
              status: PaymentJobStatus.PROCESSING,
              lockedAt: { lt: staleBefore },
            },
          ],
        },
        orderBy: { availableAt: 'asc' },
      });
      if (job === null || job.invoiceId === null) return;
      const claimed = await this.prisma.paymentJob.updateMany({
        where: {
          id: job.id,
          attempts: job.attempts,
          OR: [
            { status: PaymentJobStatus.PENDING },
            {
              status: PaymentJobStatus.PROCESSING,
              lockedAt: { lt: staleBefore },
            },
          ],
        },
        data: {
          status: PaymentJobStatus.PROCESSING,
          lockedAt: now,
          attempts: { increment: 1 },
          lastErrorCode: null,
        },
      });
      if (claimed.count !== 1) return;
      try {
        await this.invoices.expireInvoice(job.invoiceId, now);
        await this.prisma.paymentJob.update({
          where: { id: job.id },
          data: {
            status: PaymentJobStatus.COMPLETED,
            lockedAt: null,
          },
        });
      } catch {
        const exhausted = job.attempts + 1 >= MAX_JOB_ATTEMPTS;
        await this.prisma.paymentJob.update({
          where: { id: job.id },
          data: exhausted
            ? {
                status: PaymentJobStatus.FAILED,
                lockedAt: null,
                lastErrorCode: 'INVOICE_EXPIRY_FAILED',
              }
            : {
                status: PaymentJobStatus.PENDING,
                lockedAt: null,
                lastErrorCode: 'INVOICE_EXPIRY_FAILED',
                availableAt: new Date(now.getTime() + 10_000),
              },
        });
      }
    } finally {
      this.running = false;
    }
  }

  private async runSafely(): Promise<void> {
    try {
      await this.runOnce();
    } catch {
      this.logger.warn('Payment worker iteration failed');
    }
  }
}
