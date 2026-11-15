import { randomInt } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { validateEnvironment } from '../src/config/env.validation.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  OrderMediaType,
  ToolType,
  UserRole,
} from '../src/generated/prisma/enums.js';
import { CatalogAdminService } from '../src/modules/catalog/catalog-admin.service.js';
import { CatalogQueryService } from '../src/modules/catalog/catalog-query.service.js';

async function createCatalogModule(): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
      DatabaseModule,
    ],
    providers: [CatalogAdminService, CatalogQueryService],
  }).compile();
}

describe('catalog persistence (integration)', () => {
  const suffix = randomInt(1, 1_000_000);
  const telegramId = BigInt(6_000_000_000 + suffix);
  const toolCode = `TEST_DB_TOOL_${suffix}`;
  const mediaCode = `TEST_DB_MEDIA_${suffix}`;
  let module: TestingModule | undefined;

  afterAll(async () => {
    module ??= await createCatalogModule();
    const prisma = module.get(PrismaService);
    const user = await prisma.user.findUnique({ where: { telegramId } });
    if (user !== null) {
      await prisma.adminAuditEvent.deleteMany({
        where: { actorUserId: user.id },
      });
    }
    await prisma.tool.deleteMany({ where: { code: toolCode } });
    await prisma.mediaType.deleteMany({ where: { code: mediaCode } });
    await prisma.user.deleteMany({ where: { telegramId } });
    await module.close();
  });

  it('stores tools and media in PostgreSQL and reads them after restart', async () => {
    module = await createCatalogModule();
    const prisma = module.get(PrismaService);
    const catalog = module.get(CatalogAdminService);
    const query = module.get(CatalogQueryService);
    const admin = await prisma.user.create({
      data: { telegramId, role: UserRole.ADMIN },
    });

    const tool = await catalog.createTool(admin, {
      code: toolCode,
      displayName: 'Test database pen',
      type: ToolType.PEN,
      color: 'Blue',
    });
    const media = await catalog.createMediaType(admin, {
      code: mediaCode,
      displayName: 'Test database sheets',
      kind: OrderMediaType.SEPARATE_SHEETS,
      requiresMeeting: false,
    });
    await catalog.setToolActive(admin, tool.id, true);
    await catalog.setMediaTypeActive(admin, media.id, true);

    await expect(query.getAdminTool(tool.id)).resolves.toMatchObject({
      code: toolCode,
      displayName: 'Test database pen',
      isActive: true,
    });
    await expect(query.getAdminMediaType(media.id)).resolves.toMatchObject({
      code: mediaCode,
      displayName: 'Test database sheets',
      isActive: true,
    });

    await module.close();
    module = await createCatalogModule();
    const restartedQuery = module.get(CatalogQueryService);

    await expect(restartedQuery.listTools()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: tool.id })]),
    );
    await expect(restartedQuery.listMediaTypes()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: media.id })]),
    );
  });
});
