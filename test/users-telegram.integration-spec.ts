import { randomInt } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { UserRole } from '../src/generated/prisma/enums.js';
import { BotModule } from '../src/modules/bot/bot.module.js';
import { BotService } from '../src/modules/bot/bot.service.js';
import { UsersModule } from '../src/modules/users/users.module.js';
import { UsersService } from '../src/modules/users/users.service.js';
import { validateEnvironment } from '../src/config/env.validation.js';
import { PrismaService } from '../src/database/prisma.service.js';

describe('Users and Telegram integration', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let users: UsersService;
  let bot: BotService;
  let adminExisted = false;
  const clientTelegramId = BigInt(800_000_000 + randomInt(1, 10_000_000));
  const adminTelegramId = 900_000_001n;
  const updateId = 1_000_000_000 + randomInt(1, 100_000_000);

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          validate: validateEnvironment,
        }),
        LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
        UsersModule,
        BotModule,
      ],
    }).compile();

    prisma = module.get(PrismaService);
    users = module.get(UsersService);
    bot = module.get(BotService);
    adminExisted =
      (await prisma.user.findUnique({
        where: { telegramId: adminTelegramId },
      })) !== null;
  });

  afterAll(async () => {
    await prisma.processedTelegramUpdate.deleteMany({
      where: { updateId: BigInt(updateId) },
    });
    await prisma.user.deleteMany({
      where: {
        telegramId: {
          in: adminExisted
            ? [clientTelegramId]
            : [clientTelegramId, adminTelegramId],
        },
      },
    });
    await module.close();
  });

  it('upserts one user and updates mutable profile fields', async () => {
    await Promise.all([
      users.upsertTelegramUser({
        telegramId: clientTelegramId,
        username: 'first-name',
      }),
      users.upsertTelegramUser({
        telegramId: clientTelegramId,
        username: 'second-name',
      }),
    ]);
    const updated = await users.upsertTelegramUser({
      telegramId: clientTelegramId,
      username: 'current-name',
    });
    const count = await prisma.user.count({
      where: { telegramId: clientTelegramId },
    });

    expect(count).toBe(1);
    expect(updated.username).toBe('current-name');
    expect(updated.role).toBe(UserRole.CLIENT);
  });

  it('promotes only the configured Telegram ID', async () => {
    const client = await users.upsertTelegramUser({
      telegramId: clientTelegramId,
      username: 'admin',
    });
    const admin = await users.upsertTelegramUser({
      telegramId: adminTelegramId,
    });

    expect(client.role).toBe(UserRole.CLIENT);
    expect(admin.role).toBe(UserRole.ADMIN);
  });

  it('claims a concurrently delivered update once', async () => {
    const update = {
      update_id: updateId,
      message: {
        from: {
          id: Number(clientTelegramId),
          first_name: 'Client',
          is_bot: false,
        },
        chat: { id: Number(clientTelegramId), type: 'private' },
        text: '/start',
      },
    };

    const responses = await Promise.all([
      bot.process(update),
      bot.process(update),
      bot.process(update),
    ]);
    const processed = await prisma.processedTelegramUpdate.findUniqueOrThrow({
      where: { updateId: BigInt(updateId) },
    });

    expect(responses.filter(Boolean)).toHaveLength(1);
    expect(processed.status).toBe('PROCESSED');
    expect(processed.attempts).toBe(1);
  });
});
