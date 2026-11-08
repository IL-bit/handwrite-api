import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { validateEnvironment } from '../src/config/env.validation.js';

describe('Prisma integration', () => {
  it('connects and reads/writes SystemMetadata after migrations', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          validate: validateEnvironment,
        }),
        DatabaseModule,
      ],
    }).compile();
    const application = module.createNestApplication();

    await application.init();

    const prisma = application.get(PrismaService);
    const key = `integration-${randomUUID()}`;

    try {
      await prisma.systemMetadata.create({
        data: {
          key,
          value: { healthy: true },
        },
      });

      await expect(
        prisma.systemMetadata.findUniqueOrThrow({ where: { key } }),
      ).resolves.toMatchObject({
        key,
        value: { healthy: true },
      });
    } finally {
      await prisma.systemMetadata.deleteMany({ where: { key } });
      await application.close();
    }
  });
});
