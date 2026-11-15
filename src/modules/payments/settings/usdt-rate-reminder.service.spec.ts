import { jest } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client.js';
import { PaymentMethod } from '../../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../../config/app.config.js';
import type { PrismaService } from '../../../database/prisma.service.js';
import type { ManualExchangeRateService } from './manual-exchange-rate.service.js';
import type { PaymentMethodConfigService } from './payment-method-config.service.js';
import {
  USDT_RATE_REMINDER_SKIPPED_TYPE,
  USDT_RATE_REMINDER_TYPE,
  UsdtRateReminderService,
  usdtRateReminderKey,
} from './usdt-rate-reminder.service.js';

/** 23:32 Asia/Bishkek (UTC+6). */
const AT_2332 = new Date('2026-11-15T17:32:00Z');

function harness(rateCreatedAt: Date | null) {
  const rows = new Map<string, { type: string; status?: string }>();
  const createMany = jest.fn(
    (args: {
      data: Array<{ idempotencyKey: string; type: string; status?: string }>;
    }) => {
      let count = 0;
      for (const row of args.data) {
        if (rows.has(row.idempotencyKey)) continue;
        rows.set(row.idempotencyKey, row);
        count += 1;
      }
      return Promise.resolve({ count });
    },
  );
  const prisma = {
    user: { findFirst: jest.fn(() => Promise.resolve({ id: 'admin-id' })) },
    botNotification: {
      findUnique: jest.fn((args: { where: { idempotencyKey: string } }) =>
        Promise.resolve(
          rows.has(args.where.idempotencyKey) ? { id: 'existing' } : null,
        ),
      ),
      createMany,
    },
  } as unknown as PrismaService;
  const configs = {
    getActive: jest.fn(() =>
      Promise.resolve({
        method: PaymentMethod.USDT_TRC20,
        enabled: true,
        walletAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
        network: 'TRC20',
      }),
    ),
  } as unknown as PaymentMethodConfigService;
  const rates = {
    getEffective: jest.fn(() =>
      Promise.resolve(
        rateCreatedAt === null
          ? null
          : {
              id: 'rate-1',
              rate: new Prisma.Decimal('88.8'),
              createdAt: rateCreatedAt,
              validUntil: new Date('2026-11-16T08:00:00Z'),
            },
      ),
    ),
  } as unknown as ManualExchangeRateService;
  const config = {
    get: () => '900000001',
  } as unknown as ConfigService<EnvironmentVariables, true>;
  return {
    service: new UsdtRateReminderService(prisma, configs, rates, config),
    rows,
    createMany,
  };
}

describe('UsdtRateReminderService.runOnce', () => {
  it('does not remind when the rate was entered today after 12:00', async () => {
    const h = harness(AT_2332);
    await expect(h.service.runOnce(AT_2332)).resolves.toBe(false);
    const row = h.rows.get(usdtRateReminderKey(AT_2332));
    // The day is claimed, but with a delivered "skipped" row: no message.
    expect(row?.type).toBe(USDT_RATE_REMINDER_SKIPPED_TYPE);
    expect(row?.status).toBe('SENT');
    expect(
      [...h.rows.values()].some((r) => r.type === USDT_RATE_REMINDER_TYPE),
    ).toBe(false);

    const later = new Date('2026-11-15T17:50:00Z');
    await expect(h.service.runOnce(later)).resolves.toBe(false);
    expect(h.rows.size).toBe(1);
  });

  it('still reminds when the effective rate is from yesterday', async () => {
    const h = harness(new Date('2026-11-14T15:00:00Z'));
    const noon = new Date('2026-11-15T06:01:00Z'); // 12:01 Bishkek
    await expect(h.service.runOnce(noon)).resolves.toBe(true);
    expect(h.rows.get(usdtRateReminderKey(noon))?.type).toBe(
      USDT_RATE_REMINDER_TYPE,
    );
    await expect(h.service.runOnce(noon)).resolves.toBe(false);
  });

  it('reminds when there is no rate at all', async () => {
    const h = harness(null);
    await expect(h.service.runOnce(AT_2332)).resolves.toBe(true);
  });

  it('sends nothing before 12:00', async () => {
    const h = harness(null);
    await expect(
      h.service.runOnce(new Date('2026-11-15T05:59:00Z')),
    ).resolves.toBe(false);
    expect(h.createMany).not.toHaveBeenCalled();
  });
});
