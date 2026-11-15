import { randomInt } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
import {
  PaymentMethod,
  PaymentMethodConfigStatus,
  UserRole,
} from '../src/generated/prisma/enums.js';
import { ManualExchangeRateService } from '../src/modules/payments/settings/manual-exchange-rate.service.js';
import { PaymentMethodConfigService } from '../src/modules/payments/settings/payment-method-config.service.js';
import {
  UsdtRateReminderService,
  usdtRateReminderKey,
} from '../src/modules/payments/settings/usdt-rate-reminder.service.js';
import { ManualExchangeRateAdapter } from '../src/modules/payments/exchange-rate/manual-exchange-rate.adapter.js';

const WALLET = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const CARD_1 = '4111111111111111';
const CARD_2 = '5555555555554444';

function configService(values: Record<string, unknown>) {
  return {
    get: (key: string) => values[key],
  } as never;
}

describe('payment settings (integration)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  const adminTelegramId = BigInt(1_950_000_000 + randomInt(1, 10_000_000));
  let adminId: string;
  const baseEnv = {
    PAYMENT_RECEIPT_MAX_SIZE_BYTES: 5_000_000,
    PAYMENT_RECEIPT_RETENTION_DAYS: 30,
    TELEGRAM_ADMIN_ID: adminTelegramId.toString(),
  };

  async function wipe() {
    await prisma.adminAuditEvent.deleteMany({
      where: {
        entityType: { in: ['PaymentMethodConfig', 'ManualExchangeRate'] },
      },
    });
    await prisma.botNotification.deleteMany({
      where: {
        type: { in: ['PAYMENT_METHOD_CONFIG_CHANGED', 'USDT_RATE_REMINDER'] },
      },
    });
    await prisma.paymentMethodConfig.deleteMany({});
    await prisma.manualExchangeRate.deleteMany({});
  }

  function services(env: Record<string, unknown> = baseEnv) {
    const rates = new ManualExchangeRateService(prisma);
    const configs = new PaymentMethodConfigService(
      prisma,
      rates,
      configService(env),
    );
    return { rates, configs };
  }

  async function admin() {
    return prisma.user.findUniqueOrThrow({ where: { id: adminId } });
  }

  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    prisma = module.get(PrismaService);
    await wipe();
    adminId = (
      await prisma.user.create({
        data: { telegramId: adminTelegramId, role: UserRole.ADMIN },
      })
    ).id;
  });

  beforeEach(wipe);

  afterAll(async () => {
    await wipe();
    await prisma.botSession.deleteMany({ where: { userId: adminId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
    await module.close();
  });

  it('creates versions, supersedes the previous one and audits masked values', async () => {
    const { configs } = services();
    const user = await admin();
    const first = await configs.update(
      user,
      PaymentMethod.BANK_CARD,
      {
        cardNumber: '4111 1111 1111 1111',
        cardRecipient: 'Иван И.',
        enabled: true,
      },
      0,
    );
    expect(first.config.version).toBe(1);
    const second = await configs.update(
      user,
      PaymentMethod.BANK_CARD,
      { cardNumber: CARD_2 },
      1,
    );
    expect(second.config.version).toBe(2);
    const rows = await prisma.paymentMethodConfig.findMany({
      where: { method: PaymentMethod.BANK_CARD },
      orderBy: { version: 'asc' },
    });
    expect(rows.map((row) => row.status)).toEqual([
      PaymentMethodConfigStatus.SUPERSEDED,
      PaymentMethodConfigStatus.ACTIVE,
    ]);
    expect(rows[1]?.cardRecipient).toBe('Иван И.');
    const audit = await prisma.adminAuditEvent.findFirstOrThrow({
      where: { entityId: second.config.id },
    });
    expect(audit.action).toBe('PAYMENT_METHOD_CONFIG_CHANGED');
    expect(audit.metadata).toMatchObject({
      method: 'BANK_CARD',
      fromVersion: 1,
      toVersion: 2,
      changedFields: ['cardNumber'],
      cardLast4Before: '1111',
      cardLast4After: '4444',
    });
    const serialized = JSON.stringify(
      await prisma.adminAuditEvent.findMany({
        where: { entityType: 'PaymentMethodConfig' },
      }),
    );
    expect(serialized).not.toContain(CARD_1);
    expect(serialized).not.toContain(CARD_2);
    const alerts = await prisma.botNotification.count({
      where: { type: 'PAYMENT_METHOD_CONFIG_CHANGED', userId: adminId },
    });
    expect(alerts).toBe(2);
  });

  it('does not create a version for identical values and rejects stale versions', async () => {
    const { configs } = services();
    const user = await admin();
    await configs.update(
      user,
      PaymentMethod.USDT_TRC20,
      { walletAddress: WALLET, enabled: true },
      0,
    );
    const same = await configs.update(
      user,
      PaymentMethod.USDT_TRC20,
      { walletAddress: WALLET },
      1,
    );
    expect(same.changed).toBe(false);
    expect(
      await prisma.paymentMethodConfig.count({
        where: { method: PaymentMethod.USDT_TRC20 },
      }),
    ).toBe(1);
    await expect(
      configs.update(user, PaymentMethod.USDT_TRC20, { enabled: false }, 0),
    ).rejects.toThrow('PAYMENT_CONFIG_CHANGED');
  });

  it('refuses to enable a method without its mandatory details', async () => {
    const { configs } = services();
    await expect(
      configs.update(
        await admin(),
        PaymentMethod.BANK_CARD,
        { enabled: true },
        0,
      ),
    ).rejects.toThrow('Сначала укажите номер карты');
  });

  it('keeps exactly one ACTIVE version under two parallel updates', async () => {
    const { configs } = services();
    const user = await admin();
    await configs.update(
      user,
      PaymentMethod.BANK_CARD,
      { cardNumber: CARD_1, enabled: true },
      0,
    );
    const results = await Promise.allSettled([
      configs.update(user, PaymentMethod.BANK_CARD, { cardRecipient: 'A' }, 1),
      configs.update(user, PaymentMethod.BANK_CARD, { cardRecipient: 'B' }, 1),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ConflictException,
    );
    expect(
      await prisma.paymentMethodConfig.count({
        where: {
          method: PaymentMethod.BANK_CARD,
          status: PaymentMethodConfigStatus.ACTIVE,
        },
      }),
    ).toBe(1);
  });

  it('the partial unique index rejects a second ACTIVE row', async () => {
    const data = {
      method: PaymentMethod.BANK_CARD,
      status: PaymentMethodConfigStatus.ACTIVE,
      enabled: true,
      cardNumber: CARD_1,
      createdByUserId: adminId,
    };
    await prisma.paymentMethodConfig.create({ data: { ...data, version: 1 } });
    await expect(
      prisma.paymentMethodConfig.create({ data: { ...data, version: 2 } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('CHECK constraints reject an enabled card without a number', async () => {
    await expect(
      prisma.paymentMethodConfig.create({
        data: {
          method: PaymentMethod.BANK_CARD,
          version: 1,
          enabled: true,
          createdByUserId: adminId,
        },
      }),
    ).rejects.toThrow();
  });

  it('bootstraps v1 from env once, then ignores env values', async () => {
    const env = {
      ...baseEnv,
      PAYMENT_CARD_NUMBER: CARD_1,
      PAYMENT_CARD_RECIPIENT: 'Иван И.',
      USDT_TRC20_WALLET: WALLET,
    };
    const parallel = await Promise.all([
      services(env).configs.bootstrapFromEnvironment(),
      services(env).configs.bootstrapFromEnvironment(),
    ]);
    expect(parallel.flatMap((result) => result.created).sort()).toEqual([
      'BANK_CARD',
      'USDT_TRC20',
    ]);
    expect(await prisma.paymentMethodConfig.count()).toBe(2);
    const card = await services(env).configs.getActive(PaymentMethod.BANK_CARD);
    expect(card).toMatchObject({
      version: 1,
      enabled: true,
      cardNumber: CARD_1,
      cardRecipient: 'Иван И.',
    });
    expect(
      await prisma.adminAuditEvent.count({
        where: { action: 'PAYMENT_METHOD_CONFIG_BOOTSTRAPPED' },
      }),
    ).toBe(2);

    const changedEnv = { ...env, PAYMENT_CARD_NUMBER: CARD_2 };
    const again = await services(changedEnv).configs.bootstrapFromEnvironment();
    expect(again.created).toEqual([]);
    expect(again.mismatched).toEqual(['BANK_CARD']);
    expect(
      (await services(changedEnv).configs.getActive(PaymentMethod.BANK_CARD))
        ?.cardNumber,
    ).toBe(CARD_1);
  });

  it('lists available methods from config, receipt limits and the manual rate', async () => {
    const { configs, rates } = services();
    const user = await admin();
    const now = new Date('2026-11-15T06:04:00Z');
    expect(await configs.getAvailableMethods(now)).toEqual([]);
    await configs.update(
      user,
      PaymentMethod.BANK_CARD,
      { cardNumber: CARD_1, enabled: true },
      0,
    );
    await configs.update(
      user,
      PaymentMethod.USDT_TRC20,
      { walletAddress: WALLET, enabled: true },
      0,
    );
    // USDT with a wallet but no rate stays hidden.
    expect(await configs.getAvailableMethods(now)).toEqual(['BANK_CARD']);
    // Bank flow needs the receipt limit and retention.
    expect(
      await services({
        ...baseEnv,
        PAYMENT_RECEIPT_RETENTION_DAYS: undefined,
      }).configs.getAvailableMethods(now),
    ).toEqual([]);

    const rate = await rates.setRate(user, '89,5', 'по мерчантам A, B', now);
    expect(rate.validUntil.toISOString()).toBe('2026-11-16T08:00:00.000Z');
    expect(await configs.getAvailableMethods(now)).toEqual([
      'BANK_CARD',
      'USDT_TRC20',
    ]);
    // Expired.
    expect(
      await configs.getAvailableMethods(new Date('2026-11-16T08:00:00Z')),
    ).toEqual(['BANK_CARD']);
    // Revoked: hidden immediately.
    await rates.revoke(user, rate.id, new Date('2026-11-15T07:00:00Z'));
    expect(
      await configs.getAvailableMethods(new Date('2026-11-15T07:00:01Z')),
    ).toEqual(['BANK_CARD']);
    // Disabled card disappears.
    await configs.update(user, PaymentMethod.BANK_CARD, { enabled: false }, 1);
    expect(await configs.getAvailableMethods(now)).toEqual([]);
  });

  it('selects the latest non-revoked rate in its window and keeps rates immutable', async () => {
    const { rates } = services();
    const user = await admin();
    const first = await rates.setRate(
      user,
      '88',
      null,
      new Date('2026-11-14T06:00:00Z'),
    );
    const second = await rates.setRate(
      user,
      '89.5',
      null,
      new Date('2026-11-15T06:04:00Z'),
    );
    const at = new Date('2026-11-15T07:00:00Z');
    expect((await rates.getEffective(at))?.id).toBe(second.id);
    // "Оставить" re-issues the current rate with a new window.
    const kept = await rates.keepCurrent(
      user,
      second.id,
      new Date('2026-11-16T06:00:00Z'),
    );
    expect(kept.rate.toFixed(2)).toBe('89.50');
    expect(kept.validUntil.toISOString()).toBe('2026-11-17T08:00:00.000Z');
    // A button from an old notification with a stale rate id applies nothing.
    await expect(
      rates.keepCurrent(user, first.id, new Date('2026-11-16T06:05:00Z')),
    ).rejects.toThrow('EXCHANGE_RATE_CHANGED');
    expect(await prisma.manualExchangeRate.count()).toBe(3);
    const audit = await prisma.adminAuditEvent.findFirstOrThrow({
      where: { entityId: second.id },
    });
    expect(audit.metadata).toMatchObject({
      rate: '89.50000000',
      previousRate: '88.00000000',
    });
    const adapter = new ManualExchangeRateAdapter(rates);
    const quote = await adapter.getKgsPerUsdt(new Date('2026-11-16T07:00:00Z'));
    expect(quote).toMatchObject({
      source: 'ADMIN_MANUAL',
      providerRequestId: kept.id,
    });
    expect(quote.rate.equals(new Prisma.Decimal('89.5'))).toBe(true);
  });

  it('enqueues exactly one 12:00 reminder per day and none while USDT is disabled', async () => {
    const { configs, rates } = services();
    const user = await admin();
    const reminder = () =>
      new UsdtRateReminderService(
        prisma,
        configs,
        rates,
        configService(baseEnv),
      );
    const noon = new Date('2026-11-15T06:00:00Z');
    expect(await reminder().runOnce(noon)).toBe(false); // USDT not configured
    await configs.update(
      user,
      PaymentMethod.USDT_TRC20,
      { walletAddress: WALLET, enabled: false },
      0,
    );
    expect(await reminder().runOnce(noon)).toBe(false); // disabled
    await configs.update(user, PaymentMethod.USDT_TRC20, { enabled: true }, 1);
    expect(await reminder().runOnce(new Date('2026-11-15T05:59:00Z'))).toBe(
      false,
    ); // before 12:00
    const results = await Promise.all([
      reminder().runOnce(new Date('2026-11-15T09:30:00Z')), // late start
      reminder().runOnce(new Date('2026-11-15T09:30:01Z')),
      reminder().runOnce(new Date('2026-11-15T10:00:00Z')),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const sent = await prisma.botNotification.findMany({
      where: { type: 'USDT_RATE_REMINDER' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.idempotencyKey).toBe(
      usdtRateReminderKey(new Date('2026-11-15T06:00:00Z')),
    );
    expect(sent[0]?.payload).toMatchObject({ rate: null });
    // Next day: a new one.
    expect(await reminder().runOnce(new Date('2026-11-16T06:01:00Z'))).toBe(
      true,
    );
  });

  it('clears admin sessions with unconfirmed values after 10 minutes', async () => {
    const { configs } = services();
    await prisma.botSession.upsert({
      where: { userId: adminId },
      create: {
        userId: adminId,
        state: 'ADMIN_PAYMENT_CONFIG_CONFIRMATION',
        flowData: { patch: { cardNumber: CARD_2 } },
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      update: {
        state: 'ADMIN_PAYMENT_CONFIG_CONFIRMATION',
        flowData: { patch: { cardNumber: CARD_2 } },
      },
    });
    expect(await configs.purgeExpiredInputSessions(new Date())).toBe(0);
    expect(
      await configs.purgeExpiredInputSessions(
        new Date(Date.now() + 11 * 60 * 1000),
      ),
    ).toBe(1);
    const session = await prisma.botSession.findUniqueOrThrow({
      where: { userId: adminId },
    });
    expect(session.state).toBe('IDLE');
    expect(session.flowData).toBeNull();
  });
});
