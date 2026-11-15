import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  Prisma,
  type ManualExchangeRate,
  type User,
} from '../../../generated/prisma/client.js';
import {
  ExchangeRateConvention,
  UserRole,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  MANUAL_RATE_ERROR_MESSAGES,
  normalizeFreeText,
  parseManualRate,
} from '../payment-details.validation.js';
import { manualRateValidUntil } from './bishkek-time.js';

export const MANUAL_RATE_SOURCE = 'ADMIN_MANUAL';
export const MANUAL_RATE_NOTE_MAX_LENGTH = 200;
/** Change above this share of the previous rate is flagged as a likely typo. */
export const MANUAL_RATE_WARNING_PERCENT = 5;

type Client = Prisma.TransactionClient | PrismaService;

export type ManualRateWithActor = ManualExchangeRate & {
  createdBy: Pick<User, 'id' | 'username' | 'firstName' | 'lastName'>;
};

@Injectable()
export class ManualExchangeRateService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Effective rate: the latest record by `createdAt` that is not revoked and
   * whose window `validFrom <= now < validUntil` contains `now`.
   */
  async getEffective(
    now = new Date(),
    client: Client = this.prisma,
  ): Promise<ManualExchangeRate | null> {
    const latest = await client.manualExchangeRate.findFirst({
      where: { convention: ExchangeRateConvention.KGS_PER_USDT },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (latest === null) return null;
    return isRateEffective(latest, now) ? latest : null;
  }

  /** Latest record regardless of validity (for "previous rate" displays). */
  getLatest(client: Client = this.prisma) {
    return client.manualExchangeRate.findFirst({
      where: { convention: ExchangeRateConvention.KGS_PER_USDT },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  history(limit = 14): Promise<ManualRateWithActor[]> {
    return this.prisma.manualExchangeRate.findMany({
      where: { convention: ExchangeRateConvention.KGS_PER_USDT },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      include: {
        createdBy: {
          select: { id: true, username: true, firstName: true, lastName: true },
        },
      },
    });
  }

  /** Parses and stores a new rate valid until 14:00 of the next Bishkek day. */
  async setRate(
    admin: User,
    rateInput: string,
    noteInput: string | null,
    now = new Date(),
  ): Promise<ManualExchangeRate> {
    this.assertAdmin(admin);
    const parsed = parseManualRate(rateInput);
    if (!parsed.ok) {
      throw new BadRequestException(MANUAL_RATE_ERROR_MESSAGES[parsed.error]);
    }
    let note: string | null = null;
    if (noteInput !== null) {
      const normalized = normalizeFreeText(
        noteInput,
        MANUAL_RATE_NOTE_MAX_LENGTH,
      );
      if (!normalized.ok && normalized.error === 'TEXT_TOO_LONG') {
        throw new BadRequestException('MANUAL_RATE_NOTE_TOO_LONG');
      }
      note = normalized.ok ? normalized.value : null;
    }
    return this.create(admin, parsed.value, note, now, 'EXCHANGE_RATE_SET');
  }

  /**
   * «Оставить <курс>»: re-issues the currently effective rate with a fresh
   * window. Always reads the rate from the database, so a button from an old
   * notification never applies a stale value.
   */
  async keepCurrent(
    admin: User,
    expectedRateId: string,
    now = new Date(),
  ): Promise<ManualExchangeRate> {
    this.assertAdmin(admin);
    const current = await this.getEffective(now);
    if (current === null || current.id !== expectedRateId) {
      throw new ConflictException('EXCHANGE_RATE_CHANGED');
    }
    return this.create(
      admin,
      current.rate.toString(),
      current.note,
      now,
      'EXCHANGE_RATE_SET',
      { keptFromRateId: current.id },
    );
  }

  async revoke(
    admin: User,
    expectedRateId: string,
    now = new Date(),
  ): Promise<ManualExchangeRate> {
    this.assertAdmin(admin);
    return this.prisma.$transaction(async (transaction) => {
      const current = await this.getEffective(now, transaction);
      if (current === null || current.id !== expectedRateId) {
        throw new ConflictException('EXCHANGE_RATE_CHANGED');
      }
      const revoked = await transaction.manualExchangeRate.updateMany({
        where: { id: current.id, revokedAt: null },
        data: { revokedAt: now, revokedByUserId: admin.id },
      });
      if (revoked.count !== 1) {
        throw new ConflictException('EXCHANGE_RATE_CHANGED');
      }
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'EXCHANGE_RATE_REVOKED',
          entityType: 'ManualExchangeRate',
          entityId: current.id,
          metadata: {
            rate: current.rate.toFixed(8),
            validUntil: current.validUntil.toISOString(),
            revokedAt: now.toISOString(),
          },
        },
      });
      return transaction.manualExchangeRate.findUniqueOrThrow({
        where: { id: current.id },
      });
    });
  }

  private async create(
    admin: User,
    rate: string,
    note: string | null,
    now: Date,
    action: 'EXCHANGE_RATE_SET',
    extraMetadata: Record<string, string> = {},
  ): Promise<ManualExchangeRate> {
    const validUntil = manualRateValidUntil(now);
    return this.prisma.$transaction(async (transaction) => {
      const previous = await this.getLatest(transaction);
      const created = await transaction.manualExchangeRate.create({
        data: {
          convention: ExchangeRateConvention.KGS_PER_USDT,
          rate: new Prisma.Decimal(rate),
          validFrom: now,
          validUntil,
          note,
          createdByUserId: admin.id,
          createdAt: now,
        },
      });
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action,
          entityType: 'ManualExchangeRate',
          entityId: created.id,
          metadata: {
            rate: created.rate.toFixed(8),
            validFrom: created.validFrom.toISOString(),
            validUntil: created.validUntil.toISOString(),
            previousRateId: previous?.id ?? null,
            previousRate: previous?.rate.toFixed(8) ?? null,
            previousValidUntil: previous?.validUntil.toISOString() ?? null,
            ...(note === null ? {} : { note }),
            ...extraMetadata,
          },
        },
      });
      return created;
    });
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}

export function isRateEffective(
  rate: Pick<ManualExchangeRate, 'revokedAt' | 'validFrom' | 'validUntil'>,
  now: Date,
): boolean {
  return (
    rate.revokedAt === null &&
    rate.validFrom.getTime() <= now.getTime() &&
    now.getTime() < rate.validUntil.getTime()
  );
}

/** Signed change in percent from `previous` to `next`, two decimals. */
export function rateChangePercent(
  previous: Prisma.Decimal | string,
  next: Prisma.Decimal | string,
): Prisma.Decimal {
  const before = new Prisma.Decimal(previous.toString());
  const after = new Prisma.Decimal(next.toString());
  return after.minus(before).div(before).mul(100).toDecimalPlaces(2);
}
