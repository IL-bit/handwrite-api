import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PaymentMethod,
  TelegramNotificationStatus,
  UserRole,
} from '../../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../../config/app.config.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  USDT_RATE_REMINDER_HOUR,
  bishkekDateKey,
  bishkekTimeOfDay,
  isAfterReminderTime,
} from './bishkek-time.js';
import { ManualExchangeRateService } from './manual-exchange-rate.service.js';
import {
  PaymentMethodConfigService,
  hasRequiredDetails,
} from './payment-method-config.service.js';

const CHECK_INTERVAL_MS = 60_000;

export const USDT_RATE_REMINDER_TYPE = 'USDT_RATE_REMINDER';
/** Outbox row that only claims the day: never delivered to Telegram. */
export const USDT_RATE_REMINDER_SKIPPED_TYPE = 'USDT_RATE_REMINDER_SKIPPED';

export function usdtRateReminderKey(now: Date): string {
  return `usdt-rate-reminder:${bishkekDateKey(now)}`;
}

/**
 * The only USDT rate reminder: once a day at 12:00 Asia/Bishkek. The outbox
 * row (`BotNotification`) has the idempotency key `usdt-rate-reminder:<date>`,
 * so restarts and parallel instances produce exactly one message per day.
 * If the bot was down at 12:00, the first check after 12:00 that day sends it.
 * A rate already entered today after 12:00 makes the reminder pointless: the
 * day is claimed with a delivered "skipped" row and nothing is sent.
 */
@Injectable()
export class UsdtRateReminderService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(UsdtRateReminderService.name);
  private timer?: NodeJS.Timeout;
  private readonly adminTelegramId?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configs: PaymentMethodConfigService,
    private readonly rates: ManualExchangeRateService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.adminTelegramId = config.get('TELEGRAM_ADMIN_ID', { infer: true });
  }

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.runSafely(), CHECK_INTERVAL_MS);
    this.timer.unref();
    void this.runSafely();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  private async runSafely(): Promise<void> {
    try {
      await this.configs.purgeExpiredInputSessions();
      await this.runOnce();
    } catch {
      this.logger.warn('USDT_RATE_REMINDER_FAILED');
    }
  }

  /** Returns `true` when today's reminder was enqueued by this call. */
  async runOnce(now = new Date()): Promise<boolean> {
    if (!isAfterReminderTime(now) || this.adminTelegramId === undefined) {
      return false;
    }
    const usdt = await this.configs.getActive(PaymentMethod.USDT_TRC20);
    // No reminder while USDT is disabled or has no wallet.
    if (usdt === null || !usdt.enabled || !hasRequiredDetails(usdt)) {
      return false;
    }
    const admin = await this.prisma.user.findFirst({
      where: {
        telegramId: BigInt(this.adminTelegramId),
        role: UserRole.ADMIN,
        isBlocked: false,
      },
      select: { id: true },
    });
    if (admin === null) return false;
    const idempotencyKey = usdtRateReminderKey(now);
    const existing = await this.prisma.botNotification.findUnique({
      where: { idempotencyKey },
      select: { id: true },
    });
    if (existing !== null) return false;
    const rate = await this.rates.getEffective(now);
    if (rate !== null && isEnteredTodayAfterReminder(rate.createdAt, now)) {
      await this.prisma.botNotification.createMany({
        data: [
          {
            userId: admin.id,
            type: USDT_RATE_REMINDER_SKIPPED_TYPE,
            idempotencyKey,
            status: TelegramNotificationStatus.SENT,
            payload: {
              date: bishkekDateKey(now),
              reason: 'RATE_ALREADY_ENTERED_TODAY',
              rateId: rate.id,
              rateCreatedAt: rate.createdAt.toISOString(),
            },
          },
        ],
        skipDuplicates: true,
      });
      return false;
    }
    const result = await this.prisma.botNotification.createMany({
      data: [
        {
          userId: admin.id,
          type: USDT_RATE_REMINDER_TYPE,
          idempotencyKey,
          payload: {
            date: bishkekDateKey(now),
            rateId: rate?.id ?? null,
            rate: rate?.rate.toFixed(8) ?? null,
            rateCreatedAt: rate?.createdAt.toISOString() ?? null,
            validUntil: rate?.validUntil.toISOString() ?? null,
          },
        },
      ],
      skipDuplicates: true,
    });
    return result.count === 1;
  }
}

/** The rate was created today (Bishkek) at or after the 12:00 reminder. */
function isEnteredTodayAfterReminder(createdAt: Date, now: Date): boolean {
  return (
    bishkekDateKey(createdAt) === bishkekDateKey(now) &&
    createdAt.getTime() >=
      bishkekTimeOfDay(now, USDT_RATE_REMINDER_HOUR).getTime()
  );
}
