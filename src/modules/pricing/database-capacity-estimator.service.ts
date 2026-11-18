import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { pageCountForMedia } from '../document-processing/paper-size.js';
import type {
  CapacityEstimate,
  CapacityEstimatorPort,
} from './capacity-estimator.port.js';

const ESTIMATOR_VERSION = 'database-capacity-v1';
const DEFAULT_QUEUED_JOB_SECONDS = 30 * 60;
const SECONDS_PER_PAGE = 90;
const SECONDS_PER_DRAWING = 120;
const SECONDS_PER_TOOL_CHANGE = 45;
const TECHNICAL_BUFFER_SECONDS = 15 * 60;
const NOTEBOOK_INTAKE_BUFFER_SECONDS = 24 * 60 * 60;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

@Injectable()
export class DatabaseCapacityEstimator implements CapacityEstimatorPort {
  constructor(private readonly prisma: PrismaService) {}

  async estimate(
    orderId: string,
    calculatedAt: Date,
  ): Promise<CapacityEstimate> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        selectedMediaType: { select: { kind: true, metadata: true } },
        handwritingProfile: {
          select: {
            type: true,
            status: true,
            preparation: { select: { status: true } },
          },
        },
        files: {
          where: { isCurrent: true },
          take: 1,
          include: {
            analyses: {
              where: { status: 'COMPLETED' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: { toolSelections: true, drawingAssessments: true },
            },
          },
        },
      },
    });
    const analysis = order?.files[0]?.analyses[0];
    if (
      order === null ||
      order.requestedDeadline === null ||
      order.urgency === null ||
      analysis === undefined ||
      analysis.pageCount === null
    ) {
      return this.unavailable(calculatedAt, 'ORDER_INPUT_INCOMPLETE');
    }
    const customHandwritingReady =
      order.handwritingProfile?.type !== 'CUSTOM' ||
      (order.handwritingProfile.status === 'ACTIVE' &&
        order.handwritingProfile.preparation?.status === 'COMPLETED');
    if (order.urgency === 'EXPRESS' && !customHandwritingReady) {
      return {
        status: 'INFEASIBLE',
        requestedDeadline: order.requestedDeadline.toISOString(),
        earliestFeasibleCompletion: null,
        calculatedAt: calculatedAt.toISOString(),
        sourceVersion: ESTIMATOR_VERSION,
        estimatedDurationSeconds: null,
        inputSnapshot: { reason: 'CUSTOM_HANDWRITING_NOT_READY' },
      };
    }

    const pageCount =
      pageCountForMedia(analysis, order.selectedMediaType?.metadata ?? null) ??
      analysis.pageCount;
    const content = record(analysis.contentSummary);
    const drawingCount =
      typeof content?.embeddedImages === 'number' &&
      Number.isSafeInteger(content.embeddedImages)
        ? content.embeddedImages
        : analysis.drawingAssessments.length;
    const estimatedDurationSeconds =
      pageCount * SECONDS_PER_PAGE +
      drawingCount * SECONDS_PER_DRAWING +
      Math.max(0, analysis.toolSelections.length - 1) *
        SECONDS_PER_TOOL_CHANGE +
      TECHNICAL_BUFFER_SECONDS +
      (order.selectedMediaType?.kind === 'CLIENT_NOTEBOOK'
        ? NOTEBOOK_INTAKE_BUFFER_SECONDS
        : 0);
    const [jobs, reservations] = await Promise.all([
      this.prisma.productionJob.findMany({
        where: {
          status: { in: ['QUEUED', 'COMPILING', 'READY_TO_PRINT', 'PRINTING'] },
        },
        select: { estimatedDurationSeconds: true },
      }),
      this.prisma.capacityReservation.findMany({
        where: {
          orderId: { not: orderId },
          status: 'HELD',
          expiresAt: { gt: calculatedAt },
        },
        select: { estimatedDurationSeconds: true },
      }),
    ]);
    const queuedSeconds = jobs.reduce(
      (total, job) =>
        total + (job.estimatedDurationSeconds ?? DEFAULT_QUEUED_JOB_SECONDS),
      0,
    );
    const reservedSeconds = reservations.reduce(
      (total, reservation) => total + reservation.estimatedDurationSeconds,
      0,
    );
    const priorityFactor = order.urgency === 'EXPRESS' ? 0.25 : 1;
    const expectedCompletion = new Date(
      calculatedAt.getTime() +
        (Math.round(queuedSeconds * priorityFactor) +
          reservedSeconds +
          estimatedDurationSeconds) *
          1_000,
    );
    const inputSnapshot = {
      analysisId: analysis.id,
      pageCount,
      drawingCount,
      toolSelectionCount: analysis.toolSelections.length,
      queuedSeconds,
      reservedSeconds,
      mediaKind: order.selectedMediaType?.kind ?? null,
      urgency: order.urgency,
    };
    return {
      status:
        order.requestedDeadline.getTime() >= expectedCompletion.getTime()
          ? 'FEASIBLE'
          : 'INFEASIBLE',
      requestedDeadline: order.requestedDeadline.toISOString(),
      earliestFeasibleCompletion: expectedCompletion.toISOString(),
      calculatedAt: calculatedAt.toISOString(),
      sourceVersion: ESTIMATOR_VERSION,
      estimatedDurationSeconds,
      inputSnapshot,
    };
  }

  private unavailable(calculatedAt: Date, reason: string): CapacityEstimate {
    return {
      status: 'UNAVAILABLE',
      requestedDeadline: null,
      earliestFeasibleCompletion: null,
      calculatedAt: calculatedAt.toISOString(),
      sourceVersion: ESTIMATOR_VERSION,
      estimatedDurationSeconds: null,
      inputSnapshot: { reason },
    };
  }
}
