import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  ContentCategory,
  DocumentAnalysisStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  OrderFileStatus,
  OrderFileType,
  OrderStatus,
  ToolType,
  UserRole,
} from '../src/generated/prisma/enums.js';
import { CompilationApplicationService } from '../src/modules/compiler/compilation-application.service.js';
import { CompilerResourcesService } from '../src/modules/compiler/compiler-resources.service.js';

describe('compiler (integration)', () => {
  let application: INestApplication;
  let prisma: PrismaService;
  let compilations: CompilationApplicationService;
  let resources: CompilerResourcesService;
  const suffix = randomInt(1, 1_000_000);
  const adminTelegramId = BigInt(4_000_000_000 + suffix);
  const clientTelegramId = adminTelegramId + 1n;
  let adminId = '';
  let clientId = '';
  let orderId = '';
  let profileId = '';
  let toolId = '';

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    application = module.createNestApplication();
    await application.init();
    prisma = application.get(PrismaService);
    compilations = application.get(CompilationApplicationService);
    resources = application.get(CompilerResourcesService);

    const [admin, client] = await Promise.all([
      prisma.user.create({
        data: { telegramId: adminTelegramId, role: UserRole.ADMIN },
      }),
      prisma.user.create({ data: { telegramId: clientTelegramId } }),
    ]);
    adminId = admin.id;
    clientId = client.id;
    const profile = await prisma.handwritingProfile.create({
      data: {
        type: HandwritingProfileType.PRESET,
        name: `TEST_COMPILER_${suffix}`,
        status: HandwritingProfileStatus.ACTIVE,
        formatVersion: 1,
      },
    });
    profileId = profile.id;
    await resources.installPrototypeAsset(admin, profileId);
    const tool = await prisma.tool.create({
      data: {
        code: `TEST_COMPILER_${suffix}`,
        displayName: 'Test compiler pen',
        type: ToolType.PEN,
        color: 'blue',
        isActive: true,
      },
    });
    toolId = tool.id;
    const order = await prisma.order.create({
      data: {
        userId: client.id,
        status: OrderStatus.PAID,
        handwritingProfileId: profileId,
      },
    });
    orderId = order.id;
    const file = await prisma.orderFile.create({
      data: {
        orderId,
        type: OrderFileType.SOURCE_DOCX,
        originalName: 'test.docx',
        declaredMimeType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        detectedMimeType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: 100n,
        sha256: 'a'.repeat(64),
        storageKey: `orders/${orderId}/source/test.docx`,
        status: OrderFileStatus.READY,
      },
    });
    const analysis = await prisma.documentAnalysis.create({
      data: {
        orderId,
        orderFileId: file.id,
        version: 1,
        analyzerVersion: 'test',
        rendererName: 'test',
        rendererVersion: '1',
        status: DocumentAnalysisStatus.COMPLETED,
        pageCount: 1,
        paperSizes: [{ name: 'A4' }],
        contentSummary: {
          headings: 0,
          bold: false,
          italic: false,
          underline: false,
          textColors: 0,
        },
        completedAt: new Date(),
      },
    });
    await prisma.orderToolSelection.create({
      data: {
        orderId,
        analysisId: analysis.id,
        category: ContentCategory.MAIN_TEXT,
        toolId,
      },
    });
  });

  afterAll(async () => {
    const compilationRows = await prisma.compilation.findMany({
      where: { orderId },
      select: { id: true },
    });
    const compilationIds = compilationRows.map((row) => row.id);
    await prisma.compilationArtifact.deleteMany({
      where: { compilationId: { in: compilationIds } },
    });
    await prisma.compilationJob.deleteMany({
      where: { compilationId: { in: compilationIds } },
    });
    await prisma.compilation.deleteMany({
      where: { id: { in: compilationIds } },
    });
    await prisma.adminAuditEvent.deleteMany({
      where: { actorUserId: adminId },
    });
    await prisma.orderEvent.deleteMany({ where: { orderId } });
    await prisma.orderToolSelection.deleteMany({ where: { orderId } });
    await prisma.documentAnalysis.deleteMany({ where: { orderId } });
    await prisma.orderFile.deleteMany({ where: { orderId } });
    await prisma.order.deleteMany({ where: { id: orderId } });
    await prisma.handwritingAsset.deleteMany({ where: { profileId } });
    await prisma.handwritingProfile.deleteMany({ where: { id: profileId } });
    await prisma.tool.deleteMany({ where: { id: toolId } });
    await prisma.user.deleteMany({
      where: { id: { in: [adminId, clientId] } },
    });
    await application.close();
  });

  it('creates one queued compilation for concurrent identical admin requests', async () => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { id: adminId },
    });
    const key = `test:compiler:${suffix}`;
    const [first, second] = await Promise.all([
      compilations.startCompilation(admin, orderId, key),
      compilations.startCompilation(admin, orderId, key),
    ]);
    expect(first.id).toBe(second.id);
    expect(await prisma.compilation.count({ where: { orderId } })).toBe(1);
    expect(
      await prisma.compilationJob.count({ where: { compilationId: first.id } }),
    ).toBe(1);
  });

  it('rejects a non-admin start', async () => {
    const client = await prisma.user.findUniqueOrThrow({
      where: { id: clientId },
    });
    await expect(
      compilations.startCompilation(
        client,
        orderId,
        `test:compiler:denied:${suffix}`,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
