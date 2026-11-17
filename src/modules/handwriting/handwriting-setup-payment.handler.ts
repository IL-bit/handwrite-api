import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import {
  HandwritingPreparationStatus,
  HandwritingProfileStatus,
  HandwritingSourceKind,
  InvoiceStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  HANDWRITING_SETUP_PAID_EVENT,
  handwritingSetupProfileIds,
} from './handwriting-setup-line.js';
import { assertHandwritingPreparationTransition } from './handwriting-preparation-state.js';

const POLL_INTERVAL_MS = 5_000;
const MAX_OUTBOX_ATTEMPTS = 10;

function readString(payload: Prisma.JsonValue, key: string): string | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload))
    return null;
  const value = payload[key];
  return typeof value === 'string' ? value : null;
}

/**
 * Turns a confirmed setup payment into the generation key: the
 * `handwriting.setup-paid.v1` outbox event (written in the same transaction
 * as `payment.confirmed.v1`) sets `paidAt` / `paidInvoiceId` and releases an
 * AWAITING_PAYMENT preparation to PENDING. The worker never generates an SFF
 * asset for a preparation without `paidAt`.
 */
@Injectable()
export class HandwritingSetupPaymentHandler
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(HandwritingSetupPaymentHandler.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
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
          eventType: HANDWRITING_SETUP_PAID_EVENT,
          processedAt: null,
          attempts: { lt: MAX_OUTBOX_ATTEMPTS },
          availableAt: { lte: new Date() },
        },
        orderBy: { createdAt: 'asc' },
      });
      if (message === null) return;
      try {
        const invoiceId = readString(message.payload, 'invoiceId');
        if (invoiceId === null) throw new Error('INVALID_HANDWRITING_EVENT');
        await this.handleInvoicePaid(
          invoiceId,
          readString(message.payload, 'reviewedByUserId'),
        );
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
                : 'HANDWRITING_SETUP_PAYMENT_FAILED',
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
   * Idempotent: a preparation that already has `paidAt` is not touched, and
   * only profiles of the invoice owner listed in its HANDWRITING_SETUP lines
   * are considered. Returns the number of preparations marked as paid.
   */
  async handleInvoicePaid(
    invoiceId: string,
    actorUserId: string | null = null,
  ): Promise<number> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        id: true,
        status: true,
        paidAt: true,
        priceSnapshot: true,
        order: { select: { userId: true } },
      },
    });
    if (invoice === null || invoice.status !== InvoiceStatus.PAID) return 0;
    const profileIds = handwritingSetupProfileIds(invoice.priceSnapshot);
    let marked = 0;
    for (const profileId of profileIds) {
      const changed = await this.prisma.$transaction(async (transaction) => {
        const preparation = await transaction.handwritingPreparation.findFirst({
          where: { profileId, ownerId: invoice.order.userId },
          include: { profile: { select: { name: true } } },
        });
        if (preparation === null || preparation.paidAt !== null) return false;
        const startGeneration =
          preparation.status === HandwritingPreparationStatus.AWAITING_PAYMENT;
        if (startGeneration) {
          assertHandwritingPreparationTransition(
            preparation.status,
            HandwritingPreparationStatus.PENDING,
          );
        }
        const paidAt = new Date();
        const updated = await transaction.handwritingPreparation.updateMany({
          where: { id: preparation.id, paidAt: null },
          data: {
            paidAt,
            paidInvoiceId: invoice.id,
            ...(startGeneration
              ? {
                  status: HandwritingPreparationStatus.PENDING,
                  availableAt: paidAt,
                  attempts: 0,
                  lockedAt: null,
                  errorCode: null,
                }
              : {}),
          },
        });
        if (updated.count !== 1) return false;
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: actorUserId ?? preparation.ownerId,
            action: 'HANDWRITING_SETUP_PAID',
            entityType: 'HandwritingProfile',
            entityId: profileId,
            metadata: {
              preparationId: preparation.id,
              invoiceId: invoice.id,
              previousStatus: preparation.status,
              generationStarted: startGeneration,
            },
          },
        });
        const idempotencyKey = `handwriting-setup-paid:${profileId}:${invoice.id}`;
        await transaction.botNotification.upsert({
          where: { idempotencyKey },
          create: {
            userId: preparation.ownerId,
            type: 'HANDWRITING_PAYMENT_CONFIRMED',
            idempotencyKey,
            payload: {
              profileId,
              profileName: preparation.profile.name,
              generationStarted: startGeneration,
            },
          },
          update: {},
        });
        return true;
      });
      if (changed) marked += 1;
    }
    return marked;
  }

  /**
   * Payment revoked (refund): the key is withdrawn. A font that is not ACTIVE
   * yet goes back to AWAITING_PAYMENT; an activated font is never revoked
   * automatically — only by an administrator.
   */
  async revokeInvoicePayment(
    invoiceId: string,
    actorUserId: string,
  ): Promise<number> {
    const preparations = await this.prisma.handwritingPreparation.findMany({
      where: { paidInvoiceId: invoiceId },
      include: {
        profile: { select: { status: true, previewStorageKey: true } },
      },
    });
    let revoked = 0;
    for (const preparation of preparations) {
      const backToPayment =
        preparation.profile.status !== HandwritingProfileStatus.ACTIVE &&
        (
          [
            HandwritingPreparationStatus.PENDING,
            HandwritingPreparationStatus.PROCESSING,
            HandwritingPreparationStatus.AWAITING_CONFIRMATION,
          ] as HandwritingPreparationStatus[]
        ).includes(preparation.status);
      await this.prisma.$transaction(async (transaction) => {
        const latestPdf = backToPayment
          ? await transaction.handwritingSourceFile.findFirst({
              where: {
                preparationId: preparation.id,
                kind: HandwritingSourceKind.CLIENT_PDF,
                deletedAt: null,
              },
              orderBy: { version: 'desc' },
              select: { storageKey: true },
            })
          : null;
        await transaction.handwritingPreparation.update({
          where: { id: preparation.id },
          data: {
            paidAt: null,
            paidInvoiceId: null,
            ...(backToPayment
              ? {
                  status: HandwritingPreparationStatus.AWAITING_PAYMENT,
                  storageKey: latestPdf?.storageKey ?? null,
                  lockedAt: null,
                  attempts: 0,
                }
              : {}),
          },
        });
        if (
          backToPayment &&
          preparation.status ===
            HandwritingPreparationStatus.AWAITING_CONFIRMATION
        ) {
          await transaction.handwritingProfile.update({
            where: { id: preparation.profileId },
            data: { previewStorageKey: null },
          });
        }
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId,
            action: 'HANDWRITING_SETUP_PAYMENT_REVOKED',
            entityType: 'HandwritingProfile',
            entityId: preparation.profileId,
            metadata: {
              preparationId: preparation.id,
              invoiceId,
              previousStatus: preparation.status,
              backToPayment,
            },
          },
        });
      });
      revoked += 1;
    }
    return revoked;
  }

  private async runSafely(): Promise<void> {
    try {
      await this.runOnce();
    } catch {
      this.logger.warn(
        { errorCode: 'HANDWRITING_SETUP_PAYMENT_FAILED' },
        'Handwriting setup payment iteration failed',
      );
    }
  }
}
