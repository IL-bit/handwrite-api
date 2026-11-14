import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import {
  DocumentAnalysisStatus,
  DrawingAssessmentSource,
  DrawingAssessmentStatus,
  DrawingComplexity,
  DrawingType,
  OrderActorKind,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';

@Injectable()
export class DrawingAssessmentService {
  constructor(private readonly prisma: PrismaService) {}

  async ensureCandidates(orderId: string, analysisId: string): Promise<number> {
    return this.prisma.$transaction(async (transaction) => {
      const analysis = await transaction.documentAnalysis.findFirst({
        where: {
          id: analysisId,
          orderId,
          status: DocumentAnalysisStatus.COMPLETED,
          orderFile: { isCurrent: true },
        },
        include: { order: { select: { userId: true, publicId: true } } },
      });
      if (analysis === null) {
        throw new ConflictException('Drawing analysis is not current');
      }
      const summary = analysis.contentSummary;
      const count =
        typeof summary === 'object' &&
        summary !== null &&
        !Array.isArray(summary) &&
        Number.isSafeInteger(
          (summary as Record<string, unknown>).embeddedImages,
        )
          ? Number((summary as Record<string, unknown>).embeddedImages)
          : 0;
      for (let index = 0; index < count; index += 1) {
        await transaction.orderDrawingAssessment.upsert({
          where: {
            analysisId_stableKey: { analysisId, stableKey: `image:${index}` },
          },
          create: {
            orderId,
            analysisId,
            stableKey: `image:${index}`,
            drawingType: DrawingType.SKETCH,
            complexity: DrawingComplexity.SIMPLE,
            source: DrawingAssessmentSource.AUTOMATIC,
            status: DrawingAssessmentStatus.PROPOSED,
            reason: 'Ожидает оценки администратора',
          },
          update: {},
        });
      }
      if (count > 0) {
        const admin = await transaction.user.findFirst({
          where: { role: UserRole.ADMIN, isBlocked: false },
          orderBy: { createdAt: 'asc' },
        });
        if (admin !== null) {
          await transaction.botNotification.upsert({
            where: { idempotencyKey: `drawing-review:${analysisId}` },
            create: {
              userId: admin.id,
              type: 'DRAWING_ASSESSMENT_REQUIRED',
              idempotencyKey: `drawing-review:${analysisId}`,
              payload: {
                orderId,
                orderPublicId: analysis.order.publicId,
                analysisId,
                count,
              },
            },
            update: {},
          });
        }
      }
      return count;
    });
  }

  listPending() {
    return this.prisma.orderDrawingAssessment.findMany({
      where: {
        status: DrawingAssessmentStatus.PROPOSED,
        analysis: { orderFile: { isCurrent: true } },
      },
      include: { order: { select: { publicId: true } } },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
  }

  async confirm(
    actor: User,
    orderId: string,
    analysisId: string,
    candidateIndex: number,
    drawingType: DrawingType,
    complexity: DrawingComplexity,
    reason: string,
  ) {
    if (actor.role !== UserRole.ADMIN || actor.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
    if (!Number.isSafeInteger(candidateIndex) || candidateIndex < 0) {
      throw new BadRequestException('candidateIndex is invalid');
    }
    const normalizedReason = reason.trim();
    if (normalizedReason.length === 0 || normalizedReason.length > 1_000) {
      throw new BadRequestException('Assessment reason is invalid');
    }
    return this.prisma.$transaction(async (transaction) => {
      const analysis = await transaction.documentAnalysis.findFirst({
        where: {
          id: analysisId,
          orderId,
          status: DocumentAnalysisStatus.COMPLETED,
          orderFile: { isCurrent: true },
        },
      });
      const summary = analysis?.contentSummary;
      const count =
        typeof summary === 'object' &&
        summary !== null &&
        !Array.isArray(summary) &&
        Number.isSafeInteger(
          (summary as Record<string, unknown>).embeddedImages,
        )
          ? Number((summary as Record<string, unknown>).embeddedImages)
          : 0;
      if (analysis === null || candidateIndex >= count) {
        throw new ConflictException('Drawing candidate is not current');
      }
      const stableKey = `image:${candidateIndex}`;
      const assessment = await transaction.orderDrawingAssessment.upsert({
        where: { analysisId_stableKey: { analysisId, stableKey } },
        create: {
          orderId,
          analysisId,
          stableKey,
          drawingType,
          complexity,
          source: DrawingAssessmentSource.ADMIN,
          status: DrawingAssessmentStatus.CONFIRMED,
          assessedByUserId: actor.id,
          reason: normalizedReason,
        },
        update: {
          drawingType,
          complexity,
          source: DrawingAssessmentSource.ADMIN,
          status: DrawingAssessmentStatus.CONFIRMED,
          assessedByUserId: actor.id,
          reason: normalizedReason,
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: actor.id,
          action: 'DRAWING_ASSESSMENT_CONFIRMED',
          entityType: 'OrderDrawingAssessment',
          entityId: assessment.id,
          metadata: { orderId, analysisId, stableKey, drawingType, complexity },
        },
      });
      await transaction.orderEvent.create({
        data: {
          orderId,
          type: 'DRAWING_ASSESSMENT_CONFIRMED',
          actorKind: OrderActorKind.ADMIN,
          actorUserId: actor.id,
          metadata: { assessmentId: assessment.id, analysisId, stableKey },
        },
      });
      const remaining = await transaction.orderDrawingAssessment.count({
        where: {
          analysisId,
          status: { not: DrawingAssessmentStatus.CONFIRMED },
        },
      });
      if (remaining === 0) {
        const order = await transaction.order.findUniqueOrThrow({
          where: { id: orderId },
          select: { userId: true },
        });
        await transaction.botNotification.upsert({
          where: { idempotencyKey: `drawing-review-complete:${analysisId}` },
          create: {
            userId: order.userId,
            type: 'DRAWING_ASSESSMENT_COMPLETED',
            idempotencyKey: `drawing-review-complete:${analysisId}`,
            payload: { orderId, analysisId },
          },
          update: {},
        });
      }
      return assessment;
    });
  }
}
