import {
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';

export const OWN_ORDERS_PURGE_FORBIDDEN = 'OWN_ORDERS_PURGE_FORBIDDEN';

export interface OwnOrdersPurgeResult {
  orders: number;
  storageObjects: number;
}

/**
 * Lets the administrator wipe their own (test) orders with everything that
 * hangs off them, so the handwriting those orders hold can be deleted.
 * Only ever touches orders whose owner is the calling administrator.
 */
@Injectable()
export class OwnOrdersPurgeService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(STORAGE_PORT)
    private readonly storage?: StoragePort,
  ) {}

  async countOwn(admin: User): Promise<number> {
    await this.assertAdmin(this.prisma, admin);
    return this.prisma.order.count({ where: { userId: admin.id } });
  }

  async purgeOwn(admin: User): Promise<OwnOrdersPurgeResult> {
    const { orders, keys } = await this.prisma.$transaction(
      async (tx) => {
        await this.assertAdmin(tx, admin);
        return this.deleteOrdersOf(tx, admin);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 60_000,
      },
    );
    const unique = [...new Set(keys)];
    if (this.storage !== undefined) {
      const storage = this.storage;
      await Promise.allSettled(unique.map((key) => storage.delete(key)));
    }
    return { orders, storageObjects: unique.length };
  }

  /** Re-read from the database: a stale or forged user object is not enough. */
  private async assertAdmin(
    database: Prisma.TransactionClient | PrismaService,
    admin: User,
  ): Promise<void> {
    const current = await database.user.findUnique({
      where: { id: admin.id },
      select: { role: true, isBlocked: true },
    });
    if (current?.role !== UserRole.ADMIN || current.isBlocked) {
      throw new ForbiddenException(OWN_ORDERS_PURGE_FORBIDDEN);
    }
  }

  private async deleteOrdersOf(
    tx: Prisma.TransactionClient,
    admin: User,
  ): Promise<{ orders: number; keys: string[] }> {
    const orderIds = (
      await tx.order.findMany({
        where: { userId: admin.id },
        select: { id: true },
      })
    ).map(({ id }) => id);
    if (orderIds.length === 0) return { orders: 0, keys: [] };
    const byOrder = { orderId: { in: orderIds } };
    const ids = async <T extends { id: string }>(rows: Promise<T[]>) =>
      (await rows).map(({ id }) => id);

    const files = await tx.orderFile.findMany({
      where: byOrder,
      select: { id: true, storageKey: true, deletedAt: true },
    });
    const fileIds = files.map(({ id }) => id);
    const analysisIds = await ids(
      tx.documentAnalysis.findMany({ where: byOrder, select: { id: true } }),
    );
    const compilations = await tx.compilation.findMany({
      where: byOrder,
      select: {
        id: true,
        artifacts: { select: { storageKey: true } },
      },
    });
    const compilationIds = compilations.map(({ id }) => id);
    const productionJobIds = await ids(
      tx.productionJob.findMany({
        where: {
          OR: [byOrder, { compilationId: { in: compilationIds } }],
        },
        select: { id: true },
      }),
    );
    const productionArtifacts = await tx.productionArtifact.findMany({
      where: {
        OR: [
          { productionJobId: { in: productionJobIds } },
          { compilationId: { in: compilationIds } },
        ],
      },
      select: { id: true, storageKey: true },
    });
    const productionArtifactIds = productionArtifacts.map(({ id }) => id);
    const runIds = await ids(
      tx.productionRun.findMany({
        where: { productionJobId: { in: productionJobIds } },
        select: { id: true },
      }),
    );
    const archives = await tx.archive.findMany({
      where: byOrder,
      select: { id: true, storageKey: true },
    });
    const archiveIds = archives.map(({ id }) => id);
    const deliveryIds = await ids(
      tx.delivery.findMany({ where: byOrder, select: { id: true } }),
    );
    const invoiceIds = await ids(
      tx.invoice.findMany({ where: byOrder, select: { id: true } }),
    );
    const attemptIds = await ids(
      tx.paymentAttempt.findMany({
        where: {
          OR: [
            { invoiceId: { in: invoiceIds } },
            { receiptFileId: { in: fileIds } },
          ],
        },
        select: { id: true },
      }),
    );

    // Plotter execution of this order's production.
    const assignmentIds = await ids(
      tx.plotterAssignment.findMany({
        where: {
          OR: [
            { productionRunId: { in: runIds } },
            { manifestArtifactId: { in: productionArtifactIds } },
          ],
        },
        select: { id: true },
      }),
    );
    await tx.plotterExecutionEvent.deleteMany({
      where: { assignmentId: { in: assignmentIds } },
    });
    await tx.plotterAssignment.deleteMany({
      where: { id: { in: assignmentIds } },
    });
    await tx.productionOperation.deleteMany({
      where: {
        OR: [
          { productionRunId: { in: runIds } },
          { ncArtifactId: { in: productionArtifactIds } },
        ],
      },
    });
    await tx.productionRun.deleteMany({ where: { id: { in: runIds } } });
    await tx.productionArtifact.deleteMany({
      where: { id: { in: productionArtifactIds } },
    });
    await tx.productionJob.deleteMany({
      where: { id: { in: productionJobIds } },
    });

    // Compilations.
    const byCompilation = { compilationId: { in: compilationIds } };
    await tx.compilationJob.deleteMany({ where: byCompilation });
    await tx.compilationArtifact.deleteMany({ where: byCompilation });
    await tx.compilation.deleteMany({ where: { id: { in: compilationIds } } });

    // Archives and delivery.
    const byArchive = { archiveId: { in: archiveIds } };
    await tx.archiveDownload.deleteMany({ where: byArchive });
    await tx.archiveJob.deleteMany({ where: byArchive });
    await tx.archive.deleteMany({ where: { id: { in: archiveIds } } });
    const byDelivery = { deliveryId: { in: deliveryIds } };
    await tx.deliveryJob.deleteMany({ where: byDelivery });
    await tx.delivery.updateMany({
      where: { id: { in: deliveryIds } },
      data: { acceptedProposalId: null },
    });
    await tx.deliveryProposal.deleteMany({ where: byDelivery });
    await tx.delivery.deleteMany({ where: { id: { in: deliveryIds } } });

    // Money: jobs, attempts, invoices (replacements before the replaced).
    await tx.paymentJob.deleteMany({
      where: {
        OR: [
          byOrder,
          { invoiceId: { in: invoiceIds } },
          { paymentAttemptId: { in: attemptIds } },
          { orderFileId: { in: fileIds } },
        ],
      },
    });
    await tx.paymentAttempt.deleteMany({ where: { id: { in: attemptIds } } });
    // A font setup paid through one of these invoices keeps its paidAt.
    await tx.handwritingPreparation.updateMany({
      where: { paidInvoiceId: { in: invoiceIds } },
      data: { paidInvoiceId: null },
    });
    let remaining = invoiceIds;
    while (remaining.length > 0) {
      const deleted = await tx.invoice.deleteMany({
        where: {
          id: { in: remaining },
          replacementInvoices: { none: {} },
        },
      });
      if (deleted.count === 0) {
        throw new Error('Invoice replacement chain could not be removed');
      }
      remaining = await ids(
        tx.invoice.findMany({
          where: { id: { in: remaining } },
          select: { id: true },
        }),
      );
    }
    await tx.pricingAdjustment.deleteMany({ where: byOrder });
    await tx.priceQuote.deleteMany({ where: byOrder });

    // Scheduling, choices and analysis.
    await tx.capacityReservation.deleteMany({ where: byOrder });
    await tx.capacityReviewRequest.deleteMany({ where: byOrder });
    await tx.orderToolSelection.deleteMany({ where: byOrder });
    await tx.orderDrawingAssessment.deleteMany({ where: byOrder });
    await tx.telegramNotification.deleteMany({
      where: { documentAnalysisId: { in: analysisIds } },
    });
    await tx.documentJob.deleteMany({
      where: { analysisId: { in: analysisIds } },
    });
    await tx.order.updateMany({
      where: { id: { in: orderIds } },
      data: { a3RiskAcceptedAnalysisId: null },
    });
    await tx.documentAnalysis.deleteMany({
      where: { id: { in: analysisIds } },
    });
    await tx.orderFile.deleteMany({ where: { id: { in: fileIds } } });

    // Support conversations stay; they just lose the link to the order.
    await tx.supportTicket.updateMany({
      where: byOrder,
      data: { orderId: null },
    });
    await tx.orderEvent.deleteMany({ where: byOrder });
    await tx.outboxMessage.deleteMany({
      where: {
        processedAt: null,
        aggregateId: {
          in: [...orderIds, ...invoiceIds, ...compilationIds, ...deliveryIds],
        },
      },
    });
    // Bot sessions pointing at an order are detached by ON DELETE SET NULL.
    const deleted = await tx.order.deleteMany({
      where: { id: { in: orderIds }, userId: admin.id },
    });

    await tx.adminAuditEvent.create({
      data: {
        actorUserId: admin.id,
        action: 'OWN_ORDERS_PURGED',
        entityType: 'User',
        entityId: admin.id,
        metadata: { orderIds, count: deleted.count },
      },
    });

    const keys = [
      ...files
        .filter(({ deletedAt }) => deletedAt === null)
        .map(({ storageKey }) => storageKey),
      ...compilations.flatMap(({ artifacts }) =>
        artifacts.map(({ storageKey }) => storageKey),
      ),
      ...productionArtifacts.map(({ storageKey }) => storageKey),
      ...archives.flatMap(({ storageKey }) =>
        storageKey === null ? [] : [storageKey],
      ),
    ];
    return { orders: deleted.count, keys };
  }
}
