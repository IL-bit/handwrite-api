import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Prisma,
  type PaymentMethodConfig,
  type User,
} from '../../../generated/prisma/client.js';
import {
  BotSessionState,
  InvoiceStatus,
  PaymentMethod,
  PaymentMethodConfigStatus,
  UserRole,
} from '../../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../../config/app.config.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  CARD_NUMBER_ERROR_MESSAGES,
  TRC20_ADDRESS_ERROR_MESSAGES,
  maskCardNumber,
  maskWalletAddress,
  normalizeFreeText,
  validateCardNumber,
  validateTrc20Address,
} from '../payment-details.validation.js';
import { ManualExchangeRateService } from './manual-exchange-rate.service.js';

export const TRC20_NETWORK = 'TRC20';

/** Bot session states that may hold unconfirmed payment details. */
export const PAYMENT_CONFIG_SESSION_STATES: readonly BotSessionState[] = [
  BotSessionState.ADMIN_AWAITING_PAYMENT_CARD_NUMBER,
  BotSessionState.ADMIN_AWAITING_PAYMENT_CARD_RECIPIENT,
  BotSessionState.ADMIN_AWAITING_PAYMENT_CARD_BANK,
  BotSessionState.ADMIN_AWAITING_PAYMENT_USDT_WALLET,
  BotSessionState.ADMIN_AWAITING_PAYMENT_NOTE,
  BotSessionState.ADMIN_AWAITING_USDT_RATE,
  BotSessionState.ADMIN_AWAITING_USDT_RATE_NOTE,
  BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION,
];
export const CARD_TEXT_MAX_LENGTH = 100;

/** Env variables that must be set before a bank card can accept receipts. */
export const RECEIPT_UPLOAD_ENV_VARIABLES = [
  'PAYMENT_RECEIPT_MAX_SIZE_BYTES',
  'PAYMENT_RECEIPT_RETENTION_DAYS',
] as const;
export type ReceiptUploadEnvVariable =
  (typeof RECEIPT_UPLOAD_ENV_VARIABLES)[number];
export const CLIENT_NOTE_MAX_LENGTH = 500;

type Client = Prisma.TransactionClient | PrismaService;

/** Fields an administrator may change. `null` clears an optional field. */
export interface PaymentMethodConfigPatch {
  enabled?: boolean;
  cardNumber?: string;
  cardRecipient?: string | null;
  cardBankName?: string | null;
  walletAddress?: string;
  clientNote?: string | null;
}

export type PaymentConfigField =
  | 'enabled'
  | 'cardNumber'
  | 'cardRecipient'
  | 'cardBankName'
  | 'walletAddress'
  | 'clientNote';

export interface PaymentConfigUpdateResult {
  changed: boolean;
  config: PaymentMethodConfig;
  changedFields: PaymentConfigField[];
}

export type PaymentConfigWithActor = PaymentMethodConfig & {
  createdBy: Pick<User, 'id' | 'username' | 'firstName' | 'lastName'>;
};

interface ConfigValues {
  enabled: boolean;
  cardNumber: string | null;
  cardRecipient: string | null;
  cardBankName: string | null;
  walletAddress: string | null;
  network: string | null;
  clientNote: string | null;
}

const COMPARED_FIELDS: PaymentConfigField[] = [
  'enabled',
  'cardNumber',
  'cardRecipient',
  'cardBankName',
  'walletAddress',
  'clientNote',
];

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'P2002' || error.code === 'P2034')
  );
}

function emptyValues(method: PaymentMethod): ConfigValues {
  return {
    enabled: false,
    cardNumber: null,
    cardRecipient: null,
    cardBankName: null,
    walletAddress: null,
    network: method === PaymentMethod.USDT_TRC20 ? TRC20_NETWORK : null,
    clientNote: null,
  };
}

function valuesOf(config: PaymentMethodConfig): ConfigValues {
  return {
    enabled: config.enabled,
    cardNumber: config.cardNumber,
    cardRecipient: config.cardRecipient,
    cardBankName: config.cardBankName,
    walletAddress: config.walletAddress,
    network: config.network,
    clientNote: config.clientNote,
  };
}

/** Whether a version holds the mandatory details of its method. */
export function hasRequiredDetails(
  config: Pick<
    PaymentMethodConfig,
    'method' | 'cardNumber' | 'walletAddress' | 'network'
  >,
): boolean {
  return config.method === PaymentMethod.BANK_CARD
    ? config.cardNumber !== null && config.cardNumber !== ''
    : config.walletAddress !== null &&
        config.walletAddress !== '' &&
        config.network === TRC20_NETWORK;
}

@Injectable()
export class PaymentMethodConfigService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PaymentMethodConfigService.name);
  private readonly receiptUploadsConfigured: boolean;
  private readonly missingReceiptVariables: ReceiptUploadEnvVariable[];
  private readonly adminTelegramId?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rates: ManualExchangeRateService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {
    const maxSize = config.get('PAYMENT_RECEIPT_MAX_SIZE_BYTES', {
      infer: true,
    });
    const retention = config.get('PAYMENT_RECEIPT_RETENTION_DAYS', {
      infer: true,
    });
    this.missingReceiptVariables = [
      ...(typeof maxSize === 'number' && maxSize > 0
        ? []
        : (['PAYMENT_RECEIPT_MAX_SIZE_BYTES'] as const)),
      ...(typeof retention === 'number' && retention > 0
        ? []
        : (['PAYMENT_RECEIPT_RETENTION_DAYS'] as const)),
    ];
    this.receiptUploadsConfigured = this.missingReceiptVariables.length === 0;
    this.adminTelegramId = config.get('TELEGRAM_ADMIN_ID', { infer: true });
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.bootstrapFromEnvironment();
    } catch {
      this.logger.warn(
        'PAYMENT_METHOD_CONFIG_BOOTSTRAP_FAILED: payment details were not migrated from the environment',
      );
    }
    try {
      await this.warnIfBankCardHidden();
    } catch {
      // Diagnostics only: never block the start.
    }
  }

  /**
   * Warns once at start when an enabled card is hidden from clients because
   * receipt uploads are not configured. Only variable names are logged.
   */
  async warnIfBankCardHidden(): Promise<boolean> {
    if (this.receiptUploadsConfigured) return false;
    const card = await this.getActive(PaymentMethod.BANK_CARD);
    if (card?.enabled !== true) return false;
    this.logger.warn(
      `BANK_CARD_HIDDEN_RECEIPTS_NOT_CONFIGURED: the bank card is enabled but hidden from clients; set ${this.missingReceiptVariables.join(', ')} and restart`,
    );
    return true;
  }

  /** Env variables still missing for bank receipts (names only). */
  missingReceiptUploadVariables(): ReceiptUploadEnvVariable[] {
    return [...this.missingReceiptVariables];
  }

  getActive(
    method: PaymentMethod,
    client: Client = this.prisma,
  ): Promise<PaymentMethodConfig | null> {
    return client.paymentMethodConfig.findFirst({
      where: { method, status: PaymentMethodConfigStatus.ACTIVE },
    });
  }

  /**
   * Clears admin sessions that still hold an unconfirmed card number, wallet
   * or rate after the 10-minute input window (section 6.2).
   */
  async purgeExpiredInputSessions(now = new Date()): Promise<number> {
    const result = await this.prisma.botSession.updateMany({
      where: {
        state: { in: [...PAYMENT_CONFIG_SESSION_STATES] },
        updatedAt: { lt: new Date(now.getTime() - 10 * 60 * 1000) },
      },
      data: {
        state: BotSessionState.IDLE,
        flowData: Prisma.JsonNull,
        version: { increment: 1 },
      },
    });
    return result.count;
  }

  /** Bank receipts need an upload limit and a retention period (payments.md). */
  isBankFlowTechnicallyAllowed(): boolean {
    return this.receiptUploadsConfigured;
  }

  /**
   * Methods a client may pick right now. Read on every payment screen; no
   * cache, so an admin change is visible on the next screen in all instances.
   */
  async getAvailableMethods(
    now = new Date(),
    client: Client = this.prisma,
  ): Promise<PaymentMethod[]> {
    const [card, usdt] = await Promise.all([
      this.getActive(PaymentMethod.BANK_CARD, client),
      this.getActive(PaymentMethod.USDT_TRC20, client),
    ]);
    const methods: PaymentMethod[] = [];
    if (
      card?.enabled === true &&
      hasRequiredDetails(card) &&
      this.receiptUploadsConfigured
    ) {
      methods.push(PaymentMethod.BANK_CARD);
    }
    if (usdt?.enabled === true && hasRequiredDetails(usdt)) {
      const rate = await this.rates.getEffective(now, client);
      if (rate !== null) methods.push(PaymentMethod.USDT_TRC20);
    }
    return methods;
  }

  async isAvailable(
    method: PaymentMethod,
    now = new Date(),
    client: Client = this.prisma,
  ): Promise<boolean> {
    return (await this.getAvailableMethods(now, client)).includes(method);
  }

  history(limit = 10): Promise<PaymentConfigWithActor[]> {
    return this.prisma.paymentMethodConfig.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      include: {
        createdBy: {
          select: { id: true, username: true, firstName: true, lastName: true },
        },
      },
    });
  }

  /** Previous version of the same method (for history diffs). */
  previousVersion(config: Pick<PaymentMethodConfig, 'method' | 'version'>) {
    return this.prisma.paymentMethodConfig.findUnique({
      where: {
        method_version: { method: config.method, version: config.version - 1 },
      },
    });
  }

  /** Issued, still payable invoices of a method (keep their snapshot). */
  countIssuedInvoices(method: PaymentMethod): Promise<number> {
    return this.prisma.invoice.count({
      where: { status: InvoiceStatus.ISSUED, paymentMethod: method },
    });
  }

  /**
   * Validates `patch` against the current values and returns the normalized
   * merged values, or throws BadRequestException with a user-facing reason.
   */
  normalizePatch(
    method: PaymentMethod,
    patch: PaymentMethodConfigPatch,
  ): PaymentMethodConfigPatch {
    const normalized: PaymentMethodConfigPatch = {};
    if (patch.enabled !== undefined) normalized.enabled = patch.enabled;
    if (method === PaymentMethod.BANK_CARD) {
      if (patch.walletAddress !== undefined) {
        throw new BadRequestException('PAYMENT_CONFIG_FIELD_NOT_SUPPORTED');
      }
      if (patch.cardNumber !== undefined) {
        const result = validateCardNumber(patch.cardNumber);
        if (!result.ok) {
          throw new BadRequestException(
            CARD_NUMBER_ERROR_MESSAGES[result.error],
          );
        }
        normalized.cardNumber = result.value;
      }
      for (const field of ['cardRecipient', 'cardBankName'] as const) {
        const value = patch[field];
        if (value === undefined) continue;
        if (value === null) {
          normalized[field] = null;
          continue;
        }
        const result = normalizeFreeText(value, CARD_TEXT_MAX_LENGTH);
        if (!result.ok) {
          throw new BadRequestException(
            result.error === 'TEXT_EMPTY'
              ? 'Значение не может быть пустым'
              : `Не больше ${CARD_TEXT_MAX_LENGTH} символов`,
          );
        }
        normalized[field] = result.value;
      }
    } else {
      if (
        patch.cardNumber !== undefined ||
        patch.cardRecipient !== undefined ||
        patch.cardBankName !== undefined
      ) {
        throw new BadRequestException('PAYMENT_CONFIG_FIELD_NOT_SUPPORTED');
      }
      if (patch.walletAddress !== undefined) {
        const result = validateTrc20Address(patch.walletAddress);
        if (!result.ok) {
          throw new BadRequestException(
            TRC20_ADDRESS_ERROR_MESSAGES[result.error],
          );
        }
        normalized.walletAddress = result.value;
      }
    }
    if (patch.clientNote !== undefined) {
      if (patch.clientNote === null) {
        normalized.clientNote = null;
      } else {
        const result = normalizeFreeText(
          patch.clientNote,
          CLIENT_NOTE_MAX_LENGTH,
          true,
        );
        if (!result.ok) {
          throw new BadRequestException(
            result.error === 'TEXT_EMPTY'
              ? 'Значение не может быть пустым'
              : `Не больше ${CLIENT_NOTE_MAX_LENGTH} символов`,
          );
        }
        normalized.clientNote = result.value;
      }
    }
    return normalized;
  }

  /**
   * Creates the next ACTIVE version and supersedes the current one in one
   * transaction. `expectedVersion` is the version the admin looked at (`0`
   * when nothing is configured yet); a mismatch means another change won.
   * Saving identical values creates no version.
   */
  async update(
    admin: User,
    method: PaymentMethod,
    patch: PaymentMethodConfigPatch,
    expectedVersion: number,
  ): Promise<PaymentConfigUpdateResult> {
    this.assertAdmin(admin);
    const normalized = this.normalizePatch(method, patch);
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const current = await this.getActive(method, transaction);
          if ((current?.version ?? 0) !== expectedVersion) {
            throw new ConflictException('PAYMENT_CONFIG_CHANGED');
          }
          const before =
            current === null ? emptyValues(method) : valuesOf(current);
          const after: ConfigValues = {
            ...before,
            ...normalized,
            network: method === PaymentMethod.USDT_TRC20 ? TRC20_NETWORK : null,
          };
          if (after.enabled && !hasRequiredDetails({ method, ...after })) {
            throw new BadRequestException(
              method === PaymentMethod.BANK_CARD
                ? 'Сначала укажите номер карты'
                : 'Сначала укажите адрес кошелька TRC20',
            );
          }
          const changedFields = COMPARED_FIELDS.filter(
            (field) => before[field] !== after[field],
          );
          if (changedFields.length === 0 && current !== null) {
            return { changed: false, config: current, changedFields };
          }
          if (current !== null) {
            const superseded = await transaction.paymentMethodConfig.updateMany(
              {
                where: {
                  id: current.id,
                  status: PaymentMethodConfigStatus.ACTIVE,
                  version: expectedVersion,
                },
                data: { status: PaymentMethodConfigStatus.SUPERSEDED },
              },
            );
            if (superseded.count !== 1) {
              throw new ConflictException('PAYMENT_CONFIG_CHANGED');
            }
          }
          const created = await transaction.paymentMethodConfig.create({
            data: {
              method,
              version: expectedVersion + 1,
              status: PaymentMethodConfigStatus.ACTIVE,
              ...after,
              createdByUserId: admin.id,
            },
          });
          await transaction.adminAuditEvent.create({
            data: {
              actorUserId: admin.id,
              action: 'PAYMENT_METHOD_CONFIG_CHANGED',
              entityType: 'PaymentMethodConfig',
              entityId: created.id,
              metadata: auditMetadata(
                method,
                current?.version ?? null,
                created.version,
                changedFields,
                before,
                after,
              ),
            },
          });
          await this.notifyAdmins(transaction, created);
          return { changed: true, config: created, changedFields };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('PAYMENT_CONFIG_CHANGED');
      }
      throw error;
    }
  }

  /**
   * One-time migration of env payment details into version 1. Idempotent and
   * safe for parallel instances: `ON CONFLICT DO NOTHING` on (method, version)
   * plus the partial unique index on ACTIVE rows. When a version already
   * exists the env values are ignored (only a warning about the mismatch).
   */
  async bootstrapFromEnvironment(): Promise<{
    created: PaymentMethod[];
    mismatched: PaymentMethod[];
  }> {
    const cardNumber = this.config.get('PAYMENT_CARD_NUMBER', { infer: true });
    const cardRecipient = this.config.get('PAYMENT_CARD_RECIPIENT', {
      infer: true,
    });
    const wallet = this.config.get('USDT_TRC20_WALLET', { infer: true });
    const created: PaymentMethod[] = [];
    const mismatched: PaymentMethod[] = [];
    const candidates: Array<{
      method: PaymentMethod;
      values: ConfigValues;
    }> = [];
    if (cardNumber !== undefined) {
      const recipient =
        cardRecipient === undefined
          ? null
          : normalizeFreeText(cardRecipient, CARD_TEXT_MAX_LENGTH);
      candidates.push({
        method: PaymentMethod.BANK_CARD,
        values: {
          ...emptyValues(PaymentMethod.BANK_CARD),
          enabled: true,
          cardNumber,
          cardRecipient: recipient?.ok === true ? recipient.value : null,
        },
      });
    }
    if (wallet !== undefined) {
      candidates.push({
        method: PaymentMethod.USDT_TRC20,
        values: {
          ...emptyValues(PaymentMethod.USDT_TRC20),
          enabled: true,
          walletAddress: wallet,
        },
      });
    }
    if (candidates.length === 0) return { created, mismatched };

    for (const candidate of candidates) {
      const existing = await this.prisma.paymentMethodConfig.findFirst({
        where: { method: candidate.method },
        orderBy: { version: 'desc' },
      });
      if (existing !== null) {
        const active = await this.getActive(candidate.method);
        if (
          active === null ||
          (candidate.method === PaymentMethod.BANK_CARD
            ? active.cardNumber !== candidate.values.cardNumber ||
              (candidate.values.cardRecipient !== null &&
                active.cardRecipient !== candidate.values.cardRecipient)
            : active.walletAddress !== candidate.values.walletAddress)
        ) {
          mismatched.push(candidate.method);
          this.logger.warn(
            `PAYMENT_METHOD_CONFIG_ENV_IGNORED method=${candidate.method}: environment payment details differ from the active database version and are ignored`,
          );
        }
        continue;
      }
      const admin = await this.bootstrapActor();
      if (admin === null) {
        this.logger.warn(
          `PAYMENT_METHOD_CONFIG_BOOTSTRAP_SKIPPED method=${candidate.method}: TELEGRAM_ADMIN_ID is not configured`,
        );
        continue;
      }
      const inserted = await this.prisma.$transaction(async (transaction) => {
        const id = `pmc_bootstrap_${candidate.method.toLowerCase()}`;
        const v = candidate.values;
        const count = await transaction.$executeRaw`
          INSERT INTO "payment_method_configs"
            ("id", "method", "version", "status", "enabled", "card_number",
             "card_recipient", "card_bank_name", "wallet_address", "network",
             "client_note", "created_by_user_id", "created_at")
          VALUES
            (${id}, ${candidate.method}::"PaymentMethod", 1,
             'ACTIVE'::"PaymentMethodConfigStatus", ${v.enabled},
             ${v.cardNumber}, ${v.cardRecipient}, ${v.cardBankName},
             ${v.walletAddress}, ${v.network}, ${v.clientNote},
             ${admin.id}, NOW())
          ON CONFLICT DO NOTHING`;
        if (count !== 1) return false;
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'PAYMENT_METHOD_CONFIG_BOOTSTRAPPED',
            entityType: 'PaymentMethodConfig',
            entityId: id,
            metadata: auditMetadata(
              candidate.method,
              null,
              1,
              COMPARED_FIELDS.filter(
                (field) => emptyValues(candidate.method)[field] !== v[field],
              ),
              emptyValues(candidate.method),
              v,
            ),
          },
        });
        return true;
      });
      if (inserted) created.push(candidate.method);
    }
    return { created, mismatched };
  }

  private async bootstrapActor(): Promise<User | null> {
    if (this.adminTelegramId === undefined) return null;
    const telegramId = BigInt(this.adminTelegramId);
    return this.prisma.user.upsert({
      where: { telegramId },
      create: { telegramId, role: UserRole.ADMIN },
      update: { role: UserRole.ADMIN },
    });
  }

  /** Every active administrator gets a separate change alert. */
  private async notifyAdmins(
    transaction: Prisma.TransactionClient,
    config: PaymentMethodConfig,
  ): Promise<void> {
    const admins = await transaction.user.findMany({
      where: { role: UserRole.ADMIN, isBlocked: false },
      select: { id: true },
    });
    for (const admin of admins) {
      const idempotencyKey = `payment-config-changed:${config.id}:${admin.id}`;
      await transaction.botNotification.upsert({
        where: { idempotencyKey },
        create: {
          userId: admin.id,
          type: 'PAYMENT_METHOD_CONFIG_CHANGED',
          idempotencyKey,
          payload: {
            method: config.method,
            version: config.version,
            changedAt: config.createdAt.toISOString(),
          },
        },
        update: {},
      });
    }
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}

function auditMetadata(
  method: PaymentMethod,
  fromVersion: number | null,
  toVersion: number,
  changedFields: PaymentConfigField[],
  before: ConfigValues,
  after: ConfigValues,
): Prisma.InputJsonObject {
  // Full card numbers and wallet addresses never enter the audit log.
  return {
    method,
    fromVersion,
    toVersion,
    changedFields,
    enabledBefore: before.enabled,
    enabledAfter: after.enabled,
    ...(method === PaymentMethod.BANK_CARD
      ? {
          cardLast4Before: before.cardNumber?.slice(-4) ?? null,
          cardLast4After: after.cardNumber?.slice(-4) ?? null,
          cardMaskedBefore: maskCardNumber(before.cardNumber),
          cardMaskedAfter: maskCardNumber(after.cardNumber),
        }
      : {
          walletMaskedBefore:
            before.walletAddress === null
              ? null
              : maskWalletAddress(before.walletAddress),
          walletMaskedAfter:
            after.walletAddress === null
              ? null
              : maskWalletAddress(after.walletAddress),
        }),
  };
}
