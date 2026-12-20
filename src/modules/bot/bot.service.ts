import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import {
  Prisma,
  type PaymentMethodConfig,
  type User,
} from '../../generated/prisma/client.js';
import {
  BotSessionState,
  ContentCategory,
  DrawingComplexity,
  DrawingType,
  HandwritingProfileType,
  HandwritingProfileStatus,
  HandwritingPreparationStatus,
  HandwritingSourceKind,
  CatalogIssueSeverity,
  IncludedDrawingType,
  WritingStyle,
  OrderMediaType,
  OrderStatus,
  OrderUrgency,
  PaymentMethod,
  PaymentRejectionReason,
  TelegramUpdateStatus,
  UserRole,
  TariffCode,
  ToolType,
  SupportTicketStatus,
  PricingConfigurationStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { DocumentProcessingService } from '../document-processing/document-processing.service.js';
import { describeAnalysisFailure } from '../document-processing/analysis-failure.js';
import {
  blockingAnalysisWarnings,
  formatPaperSize,
  mediaFormatOf,
} from '../document-processing/paper-size.js';
import { PricingConfigurationService } from '../pricing/pricing-configuration.service.js';
import { CatalogAdminService } from '../catalog/catalog-admin.service.js';
import { CatalogQueryService } from '../catalog/catalog-query.service.js';
import {
  AutomatedHandwritingService,
  HANDWRITING_DELETE_IN_ORDER,
  HANDWRITING_DELETE_PROCESSING,
  type HandwritingTemplateStyle,
} from '../handwriting/automated-handwriting.service.js';
import { HandwritingWorkerException } from '../handwriting/handwriting-processing.engine.js';
import { CatalogReadinessService } from '../catalog/catalog-readiness.service.js';
import { CatalogBootstrapService } from '../catalog/catalog-bootstrap.service.js';
import { CATALOG_BOOTSTRAP_MANIFEST } from '../catalog/catalog-bootstrap.manifest.js';
import {
  CatalogPricingAdminService,
  SUPPORTED_TOOL_PRICING_CATEGORIES,
} from '../catalog/catalog-pricing-admin.service.js';
import { CUSTOM_HANDWRITING_PRICING_KEY } from '../catalog/system-handwriting.js';
import { CompilationApplicationService } from '../compiler/compilation-application.service.js';
import { OrderPreviewService } from '../compiler/preview/order-preview.service.js';
import { CompilerResourcesService } from '../compiler/compiler-resources.service.js';
import { ProductionQueueService } from '../production/production-queue.service.js';
import { ProductionApplicationService } from '../production/production-application.service.js';
import { ProductionCompilerService } from '../production/production-compiler.service.js';
import {
  type MarkJobReadyResult,
  ProductionRunService,
} from '../production/production-run.service.js';
import type { OperatorChecklist } from '../production/production.types.js';
import {
  COMPLETE_HARDWARE_CHECKLIST,
  HARDWARE_VERIFICATION_ITEMS,
  PlotterProfileService,
} from '../production/plotter-profile.service.js';
import {
  PlotterProfileValidationError,
  parsePlotterProfileConfiguration,
} from '../production/plotter-profile.validation.js';
import type { PlotterProfileConfiguration } from '../production/production.types.js';
import {
  describeAxisConvention,
  describeSheetMargins,
  documentMarginsFromSnapshot,
  findMediaPlacement,
} from '../production/workspace-placement.js';
import { describePageShifts, type PageShift } from '../production/page-fit.js';
import {
  describeMarkReadyConflict,
  describeProductionFailure,
  productionErrorCode,
  productionErrorDetail,
} from '../production/production-errors.js';
import { ArchiveApplicationService } from '../archive/archive-application.service.js';
import { DeliveryApplicationService } from '../delivery/delivery-application.service.js';
import { PricingApplicationService } from '../pricing/pricing-application.service.js';
import { CapacityService } from '../pricing/capacity.service.js';
import { DrawingAssessmentService } from '../pricing/drawing-assessment.service.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import {
  INVOICE_ISSUE_CONFLICT,
  invoiceIssueConflictCode,
  type InvoiceIssueConflictCode,
} from '../invoices/invoice-issue.errors.js';
import { PaymentsService } from '../payments/payments.service.js';
import {
  isReceiptErrorCode,
  type ReceiptErrorCode,
} from '../payments/receipt-validator.service.js';
import {
  PAYMENT_SELF_REVIEW_FORBIDDEN,
  PaymentReviewService,
} from '../payments/payment-review.service.js';
import {
  TRANSACTION_ALREADY_SUBMITTED,
  TRANSACTION_HASH_INVALID,
} from '../payments/payments.service.js';
import {
  CARD_TEXT_MAX_LENGTH,
  CLIENT_NOTE_MAX_LENGTH,
  PaymentMethodConfigService,
  hasRequiredDetails,
  type PaymentMethodConfigPatch,
} from '../payments/settings/payment-method-config.service.js';
import {
  MANUAL_RATE_NOTE_MAX_LENGTH,
  MANUAL_RATE_WARNING_PERCENT,
  ManualExchangeRateService,
  rateChangePercent,
} from '../payments/settings/manual-exchange-rate.service.js';
import { manualRateValidUntil } from '../payments/settings/bishkek-time.js';
import {
  MANUAL_USDT_SETTLEMENT_POLICY,
  calculateUsdtAmount,
} from '../payments/exchange-rate/exchange-rate.port.js';
import {
  CARD_NUMBER_ERROR_MESSAGES,
  MANUAL_RATE_ERROR_MESSAGES,
  TRC20_ADDRESS_ERROR_MESSAGES,
  formatCardNumber,
  maskCardNumber,
  maskCardNumberLong,
  normalizeFreeText,
  parseManualRate,
  validateCardNumber,
  validateTrc20Address,
} from '../payments/payment-details.validation.js';
import {
  readPaymentDetailsSnapshot,
  type PaymentDetailsView,
} from '../invoices/payment-details.provider.js';
import * as paymentViews from './payment-settings.view.js';
import type {
  EnvironmentVariables,
  PaymentSelfReviewPolicy,
} from '../../config/app.config.js';
import type { TelegramProfileInput } from '../users/users.types.js';
import {
  BOT_CALLBACKS,
  BOT_MESSAGES,
  PAYMENT_TERMS_VERSION,
} from './bot.constants.js';
import { TelegramAdminGuard } from './guards/telegram-admin.guard.js';
import { OwnOrdersPurgeService } from '../orders/own-orders-purge.service.js';
import { createAdminMenu } from './keyboards/admin-menu.keyboard.js';
import {
  networkErrorCode,
  TelegramFileClient,
  TelegramFileUnavailableError,
} from './telegram-file.client.js';
import { SupportService } from './support.service.js';
import {
  createMainMenu,
  type BotInlineButton,
  type BotInlineKeyboard,
} from './keyboards/main-menu.keyboard.js';
import {
  copyButton,
  escapeHtml,
  formatBishkekDate,
  formatIncludedDrawings,
  formatKgs,
  navigationKeyboard,
} from './telegram-ui.js';
import {
  ADMIN_DELIVERY_STATUS,
  ADMIN_INVOICE_STATUS,
  ADMIN_ORDER_SEARCH_HINT,
  ADMIN_ORDERS_PAGE_SIZE,
  ADMIN_PRODUCTION_STATUS,
  type AdminOrderQuery,
  clientLabel,
  clientShort,
  formatAdminDate,
  parseAdminOrderQuery,
} from './admin-orders.view.js';

const PROCESSING_LEASE_MS = 5 * 60 * 1000;
const MAX_PROCESSING_ATTEMPTS = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_UPDATES = 10;
const RATE_LIMIT_MAX_USERS = 10_000;

type IncomingBotAction =
  | { kind: 'command'; command: string; args: string[] }
  | { kind: 'text'; text: string }
  | {
      kind: 'document';
      fileId: string;
      fileName: string;
      mimeType: string;
      fileSize: number;
      /** Message caption, e.g. `/plotter_profile` for a profile upload. */
      caption?: string;
    }
  | { kind: 'photo'; fileId: string; fileSize: number }
  | { kind: 'callback'; data: string };

interface ParsedBotUpdate {
  updateId: bigint;
  chatId: string;
  /** Telegram chat type (`private`, `group`, …) when the update carries it. */
  chatType?: string;
  sourceMessageId?: number;
  profile: TelegramProfileInput;
  action: IncomingBotAction;
}

export interface BotResponse {
  chatId: string;
  text?: string;
  keyboard?: BotInlineKeyboard;
  callbackAnswer?: string;
  document?: { body: Buffer | Readable; filename: string };
  parseMode?: 'HTML';
  presentation?: 'screen' | 'new-screen' | 'event';
  deactivateSource?: boolean;
  /** Delete the incoming message (e.g. an admin message with a card number). */
  deleteSourceMessage?: boolean;
  photo?: { body: Buffer | Readable; filename: string; caption?: string };
}

type PaymentInputField =
  | 'cardNumber'
  | 'cardRecipient'
  | 'cardBankName'
  | 'walletAddress'
  | 'clientNote';

/** Unconfirmed admin input expires after 10 minutes (section 6.1). */
const PAYMENT_CONFIG_INPUT_TTL_MS = 10 * 60 * 1000;

const PAYMENT_INPUT_STATES: Record<PaymentInputField, BotSessionState> = {
  cardNumber: BotSessionState.ADMIN_AWAITING_PAYMENT_CARD_NUMBER,
  cardRecipient: BotSessionState.ADMIN_AWAITING_PAYMENT_CARD_RECIPIENT,
  cardBankName: BotSessionState.ADMIN_AWAITING_PAYMENT_CARD_BANK,
  walletAddress: BotSessionState.ADMIN_AWAITING_PAYMENT_USDT_WALLET,
  clientNote: BotSessionState.ADMIN_AWAITING_PAYMENT_NOTE,
};

const PAYMENT_CONFIG_STATES = new Set<BotSessionState>([
  ...Object.values(PAYMENT_INPUT_STATES),
  BotSessionState.ADMIN_AWAITING_USDT_RATE,
  BotSessionState.ADMIN_AWAITING_USDT_RATE_NOTE,
  BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION,
]);

const PAYMENT_INPUT_PROMPTS: Record<
  PaymentInputField,
  { title: string; text: string }
> = {
  cardNumber: {
    title: 'Номер карты',
    text: 'Отправьте номер карты сообщением. Пробелы и дефисы допустимы. Сообщение с номером бот удалит из чата.',
  },
  cardRecipient: {
    title: 'Получатель',
    text: 'Отправьте имя получателя так, как его увидит клиент (1–100 символов), например «Иван И.».',
  },
  cardBankName: {
    title: 'Банк',
    text: 'Отправьте название банка (1–100 символов), например «MBank».',
  },
  walletAddress: {
    title: 'Адрес TRC20',
    text: 'Отправьте адрес кошелька USDT в сети TRC20 (34 символа, начинается с T). Принимается только адрес TRON с верной контрольной суммой. Сообщение с адресом бот удалит из чата.',
  },
  clientNote: {
    title: 'Подсказка клиенту',
    text: 'Отправьте необязательную подсказку для экрана оплаты (до 500 символов).',
  },
};

const PAYMENT_INPUT_CALLBACKS: Record<
  string,
  { field: PaymentInputField; method: PaymentMethod }
> = {
  [BOT_CALLBACKS.ADMIN_PAYCFG_CARD_NUMBER]: {
    field: 'cardNumber',
    method: PaymentMethod.BANK_CARD,
  },
  [BOT_CALLBACKS.ADMIN_PAYCFG_CARD_RECIPIENT]: {
    field: 'cardRecipient',
    method: PaymentMethod.BANK_CARD,
  },
  [BOT_CALLBACKS.ADMIN_PAYCFG_CARD_BANK]: {
    field: 'cardBankName',
    method: PaymentMethod.BANK_CARD,
  },
  [BOT_CALLBACKS.ADMIN_PAYCFG_NOTE_CARD]: {
    field: 'clientNote',
    method: PaymentMethod.BANK_CARD,
  },
  [BOT_CALLBACKS.ADMIN_PAYCFG_USDT_WALLET]: {
    field: 'walletAddress',
    method: PaymentMethod.USDT_TRC20,
  },
  [BOT_CALLBACKS.ADMIN_PAYCFG_NOTE_USDT]: {
    field: 'clientNote',
    method: PaymentMethod.USDT_TRC20,
  },
};

interface TariffWizardData {
  step:
    | 'name'
    | 'description'
    | 'price'
    | 'drawings'
    | 'drawingCount'
    | 'validFrom'
    | 'preview'
    | 'reschedule'
    | 'reschedulePreview';
  mode?: 'create' | 'edit' | 'reschedule';
  tariffId?: string;
  baseVersionId?: string;
  code: TariffCode;
  displayName?: string;
  description?: string;
  pricePerPageKgs?: string;
  includedDrawingType?: IncludedDrawingType;
  includedDrawingCount?: number;
  validFrom?: string;
}

type PricingRuleKind =
  'drawing' | 'tool' | 'media' | 'handwriting' | 'handwritingSetup';

const TOOL_CATEGORY_LABELS: Record<ContentCategory, string> = {
  MAIN_TEXT: 'Основной текст',
  HEADINGS: 'Заголовки',
  LABELS: 'Обозначения',
  EMPHASIS: 'Выделения',
  DRAWINGS: 'Рисунки',
};

function normalizeSurcharge(value: string): string | null {
  const normalized = value.replace(',', '.');
  if (!/^(0|[1-9]\d{0,6})(?:\.\d{1,2})?$/u.test(normalized)) return null;
  const amount = new Prisma.Decimal(normalized);
  return amount.lte('1000000') ? amount.toString() : null;
}

function surchargeLabel(value: string): string {
  return new Prisma.Decimal(value).isZero()
    ? 'без доплаты'
    : `+${formatKgs(value)}`;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface OrderFlowData {
  analysisId?: string;
  categories?: ContentCategory[];
  categoryIndex?: number;
}

class InvalidTelegramUpdateError extends Error {}

type OrderSummaryView = Awaited<ReturnType<OrdersService['getSummary']>>;

/**
 * Diagnostic details for logs: exception class, Prisma/driver code and a
 * shortened message with obvious personal data (emails, long numbers such as
 * Telegram ids or phones) masked.
 */
function safeErrorDetails(error: unknown): {
  errorClass: string;
  errorMessage?: string;
  prismaCode?: string;
  causeCode?: string;
} {
  const errorClass =
    error instanceof Error
      ? error.constructor.name || error.name
      : typeof error;
  const code =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
      ? error.code
      : undefined;
  const causeCode = networkErrorCode(error);
  const message =
    error instanceof Error
      ? (error.message.split('\n').find((line) => line.trim() !== '') ?? '')
          .replace(/[\w.+-]+@[\w-]+\.[\w.]+/gu, '<email>')
          .replace(/\d{6,}/gu, '<number>')
          .trim()
          .slice(0, 300)
      : undefined;
  return {
    errorClass,
    ...(message === undefined || message === ''
      ? {}
      : { errorMessage: message }),
    ...(code === undefined ? {} : { prismaCode: code }),
    // «fetch failed» alone does not tell a timeout from a reset connection.
    ...(code === undefined && causeCode !== null ? { causeCode } : {}),
  };
}

const PRICING_RULE_LABELS: Record<string, string> = {
  tariffPricesByVersion: 'цены тарифов',
  drawingPricePerExtraByTariffVersion: 'доплаты за графику',
  drawingPricesByTypeAndComplexity: 'цены рисунков',
  toolChargesByToolAndCategory: 'правила инструментов',
  mediaPrices: 'правила носителей',
  handwritingCoefficients: 'коэффициенты почерка',
  customHandwritingSetupPrices: 'подготовка почерка',
  urgencyCoefficients: 'срочность',
  roundingPolicy: 'округление',
  quoteValidityMinutes: 'срок действия расчёта',
  schemaVersion: 'версия схемы',
};

/** Human-readable per-section diff between published and draft rules. */
export function pricingRuleChangeSummary(
  published: unknown,
  draft: unknown,
): string[] {
  const before = isRecord(published) ? published : {};
  const after = isRecord(draft) ? draft : {};
  const lines: string[] = [];
  for (const key of [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ]) {
    const label = PRICING_RULE_LABELS[key] ?? key;
    const left = before[key];
    const right = after[key];
    if (isRecord(left) && isRecord(right) && key !== 'roundingPolicy') {
      let added = 0;
      let changed = 0;
      let removed = 0;
      for (const entry of new Set([
        ...Object.keys(left),
        ...Object.keys(right),
      ])) {
        if (!(entry in left)) added += 1;
        else if (!(entry in right)) removed += 1;
        else if (JSON.stringify(left[entry]) !== JSON.stringify(right[entry]))
          changed += 1;
      }
      const parts = [
        ...(added > 0 ? [`+${added}`] : []),
        ...(changed > 0 ? [`~${changed}`] : []),
        ...(removed > 0 ? [`−${removed}`] : []),
      ];
      if (parts.length > 0) lines.push(`${label}: ${parts.join(' ')}`);
      continue;
    }
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      lines.push(`${label}: изменено`);
    }
  }
  return lines;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSafeInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || typeof value !== 'number') {
    throw new InvalidTelegramUpdateError(`Invalid ${field}`);
  }

  return value;
}

function readUpdateId(update: unknown): bigint | null {
  if (!isRecord(update)) {
    return null;
  }

  const updateId = update.update_id;
  return typeof updateId === 'number' &&
    Number.isSafeInteger(updateId) &&
    updateId >= 0
    ? BigInt(updateId)
    : null;
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseProfile(from: Record<string, unknown>): TelegramProfileInput {
  const telegramId = readSafeInteger(from.id, 'Telegram user ID');

  if (telegramId <= 0) {
    throw new InvalidTelegramUpdateError('Invalid Telegram user ID');
  }

  return {
    telegramId: BigInt(telegramId),
    username: readOptionalString(from.username),
    firstName: readOptionalString(from.first_name),
    lastName: readOptionalString(from.last_name),
    languageCode: readOptionalString(from.language_code),
  };
}

function normalizeCommand(text: string): string {
  const firstToken = text.trim().split(/\s+/u)[0] ?? '';
  return firstToken.split('@')[0]?.toLowerCase() ?? '';
}

function commandArguments(text: string): string[] {
  return text.trim().split(/\s+/u).slice(1);
}

function parseUpdate(update: unknown): ParsedBotUpdate {
  if (!isRecord(update)) {
    throw new InvalidTelegramUpdateError('Invalid update');
  }

  const updateId = readUpdateId(update);

  if (updateId === null) {
    throw new InvalidTelegramUpdateError('Invalid update ID');
  }

  if (isRecord(update.message)) {
    const message = update.message;

    if (!isRecord(message.from) || !isRecord(message.chat)) {
      throw new InvalidTelegramUpdateError('Missing message actor');
    }

    const chatId = readSafeInteger(message.chat.id, 'chat ID');
    const text = readOptionalString(message.text) ?? '';
    let action: IncomingBotAction;
    if (isRecord(message.document)) {
      const document = message.document;
      // Telegram may omit file_name and mime_type; downstream checks rely on
      // the file signature, so missing metadata becomes empty strings.
      if (
        typeof document.file_id !== 'string' ||
        (document.file_name !== undefined &&
          typeof document.file_name !== 'string') ||
        (document.mime_type !== undefined &&
          typeof document.mime_type !== 'string')
      ) {
        throw new InvalidTelegramUpdateError('Invalid document metadata');
      }
      action = {
        kind: 'document',
        fileId: document.file_id,
        fileName: document.file_name ?? '',
        mimeType: document.mime_type ?? '',
        fileSize: readSafeInteger(document.file_size, 'document size'),
        caption: readOptionalString(message.caption) ?? '',
      };
    } else if (Array.isArray(message.photo) && message.photo.length > 0) {
      // Telegram sends several sizes; the last one is the largest.
      const largest: unknown = message.photo[message.photo.length - 1];
      if (!isRecord(largest) || typeof largest.file_id !== 'string') {
        throw new InvalidTelegramUpdateError('Invalid photo metadata');
      }
      action = {
        kind: 'photo',
        fileId: largest.file_id,
        fileSize:
          typeof largest.file_size === 'number' &&
          Number.isSafeInteger(largest.file_size)
            ? largest.file_size
            : 0,
      };
    } else if (text.trim().startsWith('/')) {
      action = {
        kind: 'command',
        command: normalizeCommand(text),
        args: commandArguments(text),
      };
    } else {
      action = { kind: 'text', text };
    }

    const sourceMessageId = message.message_id;
    return {
      updateId,
      chatId: String(chatId),
      ...(typeof message.chat.type === 'string'
        ? { chatType: message.chat.type }
        : {}),
      ...(typeof sourceMessageId === 'number' &&
      Number.isSafeInteger(sourceMessageId)
        ? { sourceMessageId }
        : {}),
      profile: parseProfile(message.from),
      action,
    };
  }

  if (isRecord(update.callback_query)) {
    const callback = update.callback_query;

    if (!isRecord(callback.from)) {
      throw new InvalidTelegramUpdateError('Missing callback actor');
    }

    const profile = parseProfile(callback.from);

    const callbackMessage = isRecord(callback.message)
      ? callback.message
      : null;
    const callbackChat =
      callbackMessage !== null && isRecord(callbackMessage.chat)
        ? callbackMessage.chat
        : null;
    const callbackChatId = callbackChat?.id;

    return {
      updateId,
      chatId:
        typeof callbackChatId === 'number' &&
        Number.isSafeInteger(callbackChatId)
          ? String(callbackChatId)
          : profile.telegramId.toString(),
      ...(typeof callbackChat?.type === 'string'
        ? { chatType: callbackChat.type }
        : {}),
      ...(callbackMessage === null
        ? {}
        : {
            sourceMessageId: readSafeInteger(
              callbackMessage.message_id,
              'callback message ID',
            ),
          }),
      profile,
      action: {
        kind: 'callback',
        data: readOptionalString(callback.data) ?? '',
      },
    };
  }

  throw new InvalidTelegramUpdateError('Unsupported update type');
}

function isUniqueConstraintError(error: unknown): boolean {
  return isRecord(error) && error.code === 'P2002';
}

/** Client-facing reason and fix for each card receipt rejection code. */
const RECEIPT_REJECTION_REASONS: Record<ReceiptErrorCode, string> = {
  RECEIPT_TOO_LARGE:
    'Файл больше допустимого размера. Сохраните чек без лишних страниц или сожмите PDF.',
  RECEIPT_NOT_PDF:
    'Это не PDF-файл. Сохраните чек из приложения банка как PDF и отправьте его документом.',
  RECEIPT_ACTIVE_CONTENT:
    'Чек содержит активное содержимое (скрипты или вложенные файлы). Пришлите другой PDF — например, выгрузку чека заново из приложения банка.',
  RECEIPT_UNREADABLE:
    'Не удалось прочитать PDF. Сохраните чек заново из приложения банка и отправьте ещё раз.',
  RECEIPT_TOO_MANY_PAGES:
    'В PDF слишком много страниц (больше 20). Отправьте только страницу с чеком.',
};

@Injectable()
export class BotService {
  private readonly rateLimits = new Map<bigint, RateLimitEntry>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly adminGuard: TelegramAdminGuard,
    @InjectPinoLogger(BotService.name)
    private readonly logger: PinoLogger,
    @Optional() private readonly orders?: OrdersService,
    @Optional() private readonly documents?: DocumentProcessingService,
    @Optional() private readonly telegramFiles?: TelegramFileClient,
    @Optional() config?: ConfigService<EnvironmentVariables, true>,
    @Optional()
    private readonly pricingConfiguration?: PricingConfigurationService,
    @Optional() private readonly catalogAdmin?: CatalogAdminService,
    @Optional() private readonly catalogQuery?: CatalogQueryService,
    @Optional() private readonly compilations?: CompilationApplicationService,
    @Optional() private readonly compilerResources?: CompilerResourcesService,
    @Optional() private readonly productionQueue?: ProductionQueueService,
    @Optional()
    private readonly productionApplication?: ProductionApplicationService,
    @Optional() private readonly productionCompiler?: ProductionCompilerService,
    @Optional() private readonly productionRuns?: ProductionRunService,
    @Optional() private readonly archives?: ArchiveApplicationService,
    @Optional() private readonly deliveries?: DeliveryApplicationService,
    @Optional() private readonly pricingApplication?: PricingApplicationService,
    @Optional() private readonly capacity?: CapacityService,
    @Optional() private readonly drawingAssessments?: DrawingAssessmentService,
    @Optional() private readonly invoices?: InvoicesService,
    @Optional() private readonly payments?: PaymentsService,
    @Optional() private readonly paymentReview?: PaymentReviewService,
    @Optional()
    private readonly customHandwriting?: AutomatedHandwritingService,
    @Optional() private readonly catalogReadiness?: CatalogReadinessService,
    @Optional() private readonly catalogBootstrap?: CatalogBootstrapService,
    @Optional()
    private readonly catalogPricingAdmin?: CatalogPricingAdminService,
    @Optional() private readonly support?: SupportService,
    @Optional()
    private readonly paymentConfigs?: PaymentMethodConfigService,
    @Optional()
    private readonly exchangeRates?: ManualExchangeRateService,
    @Optional() private readonly plotterProfiles?: PlotterProfileService,
    @Optional() private readonly orderPreview?: OrderPreviewService,
    @Optional() private readonly ownOrdersPurge?: OwnOrdersPurgeService,
  ) {
    this.documentMaxSize =
      config?.get('DOCUMENT_MAX_SIZE_BYTES', { infer: true }) ?? 20_000_000;
    this.paymentSelfReviewPolicy =
      config?.get('PAYMENT_SELF_REVIEW_POLICY', { infer: true }) ??
      'ALLOW_WITH_CONFIRMATION';
  }

  private readonly documentMaxSize: number;
  /** Whether the admin may review payments of orders they placed themselves. */
  private readonly paymentSelfReviewPolicy: PaymentSelfReviewPolicy;

  async process(update: unknown): Promise<BotResponse | null> {
    const updateId = readUpdateId(update);

    if (updateId === null || !(await this.claimUpdate(updateId))) {
      return null;
    }

    let parsed: ParsedBotUpdate | null = null;
    let user: User | null = null;
    try {
      parsed = parseUpdate(update);
      user = await this.users.upsertTelegramUser(parsed.profile);
      let response: BotResponse;
      try {
        response = await this.createResponse(parsed, user);
      } catch (error) {
        const known = this.knownErrorResponse(parsed, user, error);
        if (known === null) throw error;
        response = known;
      }

      await this.markProcessed(updateId);
      return response;
    } catch (error) {
      if (error instanceof InvalidTelegramUpdateError) {
        await this.markProcessed(updateId);
        return null;
      }

      await this.markFailed(updateId, 'BOT_PROCESSING_FAILED').catch(
        () => undefined,
      );
      const requestId = this.requestId(updateId);
      this.logger.warn(
        {
          updateId: updateId.toString(),
          errorCode: 'BOT_PROCESSING_FAILED',
          requestId,
          ...safeErrorDetails(error),
        },
        'Telegram update processing failed',
      );
      if (parsed === null || user === null) throw error;
      // Never leave an action without a visible answer: the transport can
      // answer a callback only once, so the failure must be a screen.
      return this.unexpectedErrorResponse(parsed, user, requestId);
    }
  }

  private requestId(updateId: bigint): string {
    return `HW-${updateId.toString(36).toUpperCase().slice(-6)}`;
  }

  private async unexpectedErrorResponse(
    update: ParsedBotUpdate,
    user: User,
    requestId: string,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id).catch(() => null);
    const orderId =
      session?.orderId ??
      (await this.orders?.findActiveDraft(user.id).catch(() => null))?.id ??
      null;
    const callback =
      update.action.kind === 'callback' ? update.action.data : null;
    const rows: BotInlineKeyboard['inline_keyboard'] = [];
    if (callback !== null && this.isSafeToRetry(callback)) {
      rows.push([{ text: '🔄 Повторить', callback_data: callback }]);
    }
    rows.push([
      {
        text: '📦 Открыть заказ',
        callback_data:
          orderId === null ? BOT_CALLBACKS.MY_ORDERS : `order:v:${orderId}`,
      },
    ]);
    rows.push([{ text: '📞 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }]);
    return {
      ...this.screen(
        update,
        `<b>⚠️ Не удалось выполнить действие</b>\n\nДанные заказа сохранены. Повторите действие или откройте заказ — бот покажет актуальный шаг.\n\nКод обращения: <code>${requestId}</code>`,
        navigationKeyboard(rows),
      ),
      presentation: 'new-screen',
      callbackAnswer: 'Не удалось выполнить действие',
    };
  }

  /** Callbacks whose repetition cannot create a second reservation, quote or payment. */
  private isSafeToRetry(callback: string): boolean {
    return (
      callback === BOT_CALLBACKS.ORDER_URGENCY_STANDARD ||
      callback === BOT_CALLBACKS.ORDER_URGENCY_EXPRESS ||
      callback === BOT_CALLBACKS.ORDER_STATUS ||
      callback === BOT_CALLBACKS.ORDER_CALCULATE ||
      /^order:(?:continue|v):[a-z0-9-]{1,40}$/u.test(callback) ||
      !this.isMutationCallback(callback)
    );
  }

  async getActiveScreen(telegramId: bigint): Promise<number | null> {
    const session = await this.prisma.botSession.findFirst({
      where: {
        user: { telegramId },
        expiresAt: { gt: new Date() },
      },
      select: { screenMessageId: true },
    });
    return session?.screenMessageId ?? null;
  }

  async reserveScreen(telegramId: bigint): Promise<number | null> {
    const user = await this.prisma.user.findUnique({
      where: { telegramId },
      select: { id: true },
    });
    if (user === null) return null;
    const session = await this.prisma.botSession.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        state: BotSessionState.IDLE,
        screenRevision: 1,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
      // Only the screen revision moves here. The state `version` belongs to
      // setSession()/workers; sharing it let any state write of the same or a
      // parallel update discard the freshly delivered screen id (D3).
      update: {
        screenRevision: { increment: 1 },
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
      select: { screenRevision: true },
    });
    return session.screenRevision;
  }

  async rememberReservedScreen(
    telegramId: bigint,
    messageId: number,
    revision: number,
  ): Promise<boolean> {
    const updated = await this.prisma.botSession.updateMany({
      where: { user: { telegramId }, screenRevision: revision },
      data: {
        screenMessageId: messageId,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
    return updated.count === 1;
  }

  private async createResponse(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (user.isBlocked) {
      return this.reply(update, BOT_MESSAGES.BLOCKED);
    }

    if (this.isRateLimited(user.telegramId)) {
      return this.reply(update, BOT_MESSAGES.RATE_LIMITED);
    }

    if (update.action.kind === 'callback') {
      return this.handleCallback(update, user);
    }

    if (update.action.kind === 'text') {
      return this.handleText(update, user);
    }

    if (update.action.kind === 'document') {
      return this.handleDocument(update, user);
    }

    if (update.action.kind === 'photo') {
      return this.handlePhoto(update, user);
    }

    switch (update.action.command) {
      case '/start':
        return (await this.orders?.findActiveDraft(user.id)) === null ||
          this.orders === undefined
          ? this.screen(update, BOT_MESSAGES.START, createMainMenu(user.role))
          : this.startOrder(update, user);
      case '/help':
        return this.showHelp(update, user);
      case '/cancel':
        return this.handleCancel(update, user);
      case '/pricing_draft':
        return this.createPricingDraft(update, user);
      case '/pricing_set_tariff':
        return this.setPricingTariff(update, user);
      case '/pricing_set_validity':
        return this.setPricingValidity(update, user);
      case '/pricing_set_rounding':
        return this.setPricingRounding(update, user);
      case '/pricing_preview':
        return this.previewPricing(update, user);
      case '/pricing_publish':
        return this.publishPricing(update, user);
      case '/catalog_tariff_create':
        return this.createCatalogTariff(update, user);
      case '/catalog_tariff_active':
        return this.setCatalogActive(update, user, 'tariff');
      case '/catalog_tool_create':
        return this.createCatalogTool(update, user);
      case '/catalog_tool_active':
        return this.setCatalogActive(update, user, 'tool');
      case '/catalog_media_create':
        return this.createCatalogMedia(update, user);
      case '/catalog_media_active':
        return this.setCatalogActive(update, user, 'media');
      case '/catalog_handwriting_create':
        return this.createCatalogHandwriting(update, user);
      case '/catalog_handwriting_status':
        return this.setCatalogHandwritingStatus(update, user);
      case '/compiler_install_asset':
        return this.installCompilerAsset(update, user);
      case '/compile':
        return this.startCompilation(update, user);
      case '/compilation_status':
        return this.showCompilationStatus(update, user);
      case '/compilation_preview':
        return this.showCompilationPreview(update, user);
      case '/production_queue':
        return this.showProductionQueue(update, user);
      case '/production_generate':
        return this.generateProductionArtifacts(update, user);
      case '/production_rank':
        return this.setProductionRank(update, user);
      case '/production_start':
        return this.startProductionRun(update, user);
      case '/production_operation_start':
        return this.startProductionOperation(update, user);
      case '/production_operation_complete':
        return this.completeProductionOperation(update, user);
      case '/production_operation_fail':
        return this.failProductionOperation(update, user);
      case '/production_finish':
        return this.finishProductionRun(update, user);
      case '/production_abort':
        return this.abortProductionRun(update, user);
      case '/production_download':
        return this.downloadProductionArtifact(update, user);
      case '/plotter_profiles':
      case '/plotter_profile':
        return this.showPlotterProfiles(update, user);
      case '/production_reprint':
        return this.createProductionReprint(update, user);
      case '/archive_list':
        return this.showArchives(update, user);
      case '/archive_download':
        return this.downloadArchive(update, user);
      case '/archive_confirm':
        return this.confirmArchiveDownload(update, user);
      case '/archive_regenerate':
        return this.regenerateArchive(update, user);
      case '/delivery_list':
        return this.showDeliveries(update, user);
      case '/delivery_propose':
        return this.createDeliveryProposal(update, user);
      case '/delivery_handover':
        return this.handOverDelivery(update, user);
      case '/delivery_accept':
        return this.respondToDelivery(update, user, 'ACCEPT');
      case '/delivery_decline':
        return this.respondToDelivery(update, user, 'DECLINE');
      case '/delivery_confirm':
        return this.confirmDeliveryReceipt(update, user);
      case '/notebook_intake':
        return this.confirmNotebookIntake(update, user);
      default:
        return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
  }

  private async handleCallback(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const callback =
      update.action.kind === 'callback' ? update.action.data : '';
    const persistentEventCallback =
      callback.startsWith('delivery:') ||
      callback.startsWith('d:') ||
      callback.startsWith('a:') ||
      callback.startsWith('r:') ||
      callback.startsWith('event:') ||
      callback.startsWith('admin:pay:');
    let staleScreen = false;
    if (update.sourceMessageId !== undefined && !persistentEventCallback) {
      const session = await this.getSession(user.id);
      staleScreen =
        session?.screenMessageId !== null &&
        session?.screenMessageId !== undefined &&
        session.screenMessageId !== update.sourceMessageId;
      const staleUrgency = staleScreen
        ? this.urgencyFromCallback(callback)
        : null;
      const urgencyStillValid =
        staleUrgency !== null &&
        (await this.canApplyUrgencyFromStaleScreen(
          user,
          session,
          staleUrgency,
        ));
      if (urgencyStillValid) {
        // The urgency screen is a fresh message whose id may not have been
        // recorded (lost screen race). The DB still expects exactly this
        // choice, so the action is executed instead of resetting the flow.
        this.logger.info(
          { errorCode: 'STALE_URGENCY_ACCEPTED' },
          'Urgency choice accepted from an unrecorded screen',
        );
      } else if (staleScreen && this.isMutationCallback(callback)) {
        this.logger.info(
          { errorCode: 'STALE_MUTATION_REJECTED' },
          'Stale Telegram mutation rejected',
        );
        const current = callback.startsWith('order:')
          ? await this.recoverOrderFlow(update, user)
          : this.screen(
              update,
              '<b>Данные обновлены</b>\n\nДействие со старого сообщения не выполнено. Открой актуальный раздел и подтверди его ещё раз.',
              createMainMenu(user.role),
            );
        return {
          ...current,
          presentation: 'new-screen',
          callbackAnswer: 'Данные обновлены',
          deactivateSource: true,
        };
      }
    }

    const response = await this.routeCallback(update, user);
    if (staleScreen) {
      this.logger.info(
        { errorCode: 'STALE_SCREEN_RECOVERED' },
        'Stale Telegram screen recovered',
      );
    }
    return staleScreen
      ? {
          ...response,
          presentation: 'new-screen',
          callbackAnswer: 'Экран обновлён',
          deactivateSource: true,
        }
      : response;
  }

  private async routeCallback(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const callback =
      update.action.kind === 'callback' ? update.action.data : '';

    if (
      callback === BOT_CALLBACKS.ADMIN_PAYCFG ||
      callback.startsWith(`${BOT_CALLBACKS.ADMIN_PAYCFG}:`)
    ) {
      return this.handlePaymentConfigCallback(update, user, callback);
    }
    const reinvoice = /^event:reinvoice:([a-z0-9-]{1,40})$/u.exec(callback);
    if (reinvoice !== null) {
      return this.reissueAfterRejection(update, user, reinvoice[1] ?? '');
    }
    if (callback === BOT_CALLBACKS.ORDER_PAYMENT_DONE) {
      return this.startPaymentEvidence(update, user);
    }
    if (callback === BOT_CALLBACKS.ORDER_PAYMENT_TERMS_ACCEPT) {
      return this.acceptPaymentTerms(update, user);
    }
    if (callback === BOT_CALLBACKS.PAYMENT_RULES) {
      return this.showPaymentRules(update);
    }

    const ordersPage = /^orders:p:(\d{1,4})$/u.exec(callback);
    if (ordersPage !== null) {
      return this.showOrders(update, user, Number(ordersPage[1]));
    }
    const orderCard = /^order:v:([a-z0-9-]{1,40})$/u.exec(callback);
    if (orderCard !== null) {
      return this.showOrderCard(update, user, orderCard[1] ?? '');
    }
    const orderContinuation = /^order:continue:([a-z0-9-]{1,40})$/u.exec(
      callback,
    );
    if (orderContinuation !== null) {
      return this.continueOrder(update, user, orderContinuation[1] ?? '');
    }
    const orderReplaceDocument =
      /^(?:order|event):redoc:([a-z0-9-]{1,40})$/u.exec(callback);
    if (orderReplaceDocument !== null) {
      const response = await this.replaceDocumentForOrder(
        update,
        user,
        orderReplaceDocument[1] ?? '',
      );
      return callback.startsWith('event:')
        ? { ...response, presentation: 'new-screen' }
        : response;
    }
    const orderReanalyze =
      /^(?:order|event):reanalyze:([a-z0-9-]{1,40})$/u.exec(callback);
    if (orderReanalyze !== null) {
      const response = await this.retryDocumentAnalysis(
        update,
        user,
        orderReanalyze[1] ?? '',
      );
      return callback.startsWith('event:')
        ? { ...response, presentation: 'new-screen' }
        : response;
    }
    const orderPreview = /^order:preview:([a-z0-9-]{1,40})$/u.exec(callback);
    if (orderPreview !== null) {
      return this.showOrderPreview(update, user, orderPreview[1] ?? '');
    }
    const orderFree = /^order:free:(confirm:)?([a-z0-9-]{1,40})$/u.exec(
      callback,
    );
    if (orderFree !== null) {
      return orderFree[1] === undefined
        ? this.askAdminFreeOrder(update, user, orderFree[2] ?? '')
        : this.completeAdminFreeOrder(update, user, orderFree[2] ?? '');
    }
    const orderPayment = /^order:pay:([a-z0-9-]{1,40})$/u.exec(callback);
    if (orderPayment !== null) {
      return this.resumePayment(update, user, orderPayment[1] ?? '');
    }
    const eventOrderCard = /^event:order:([a-z0-9-]{1,40})$/u.exec(callback);
    if (eventOrderCard !== null) {
      const response = await this.showOrderCard(
        update,
        user,
        eventOrderCard[1] ?? '',
      );
      return { ...response, presentation: 'new-screen' };
    }
    const productionCard = /^p:v:([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionCard !== null) {
      return this.showProductionJob(update, user, productionCard[1] ?? '');
    }
    const eventProductionJob = /^event:pjob:([a-z0-9-]{1,40})$/u.exec(callback);
    if (eventProductionJob !== null) {
      const response = await this.showProductionJob(
        update,
        user,
        eventProductionJob[1] ?? '',
      );
      return { ...response, presentation: 'new-screen' };
    }
    // p:x — ask; p:x:<shown at, base36 ms> — clear what existed back then.
    const productionClear = /^p:x(?::([a-z0-9]{1,12}))?$/u.exec(callback);
    if (productionClear !== null) {
      return this.forceClearProductionFromUi(
        update,
        user,
        productionClear[1] ?? null,
      );
    }
    if (callback === 'p:xl') return this.showClearedProduction(update, user);
    const productionRestore = /^p:xr:([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionRestore !== null) {
      return this.restoreProductionFromUi(
        update,
        user,
        productionRestore[1] ?? '',
      );
    }
    const productionDownload = /^p:d:([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionDownload !== null) {
      return this.sendProductionArtifact(
        update,
        user,
        productionDownload[1] ?? '',
      );
    }
    const productionEnqueue = /^p:q:([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionEnqueue !== null) {
      return this.enqueuePaidOrderFromUi(
        update,
        user,
        productionEnqueue[1] ?? '',
      );
    }
    const productionRetry = /^p:r:([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionRetry !== null) {
      return this.retryProductionGenerationFromUi(
        update,
        user,
        productionRetry[1] ?? '',
      );
    }
    const plotterProfileAction = /^pp:(v|k|kc|r|rc):([a-z0-9-]{1,40})$/u.exec(
      callback,
    );
    if (plotterProfileAction !== null) {
      return this.handlePlotterProfileAction(
        update,
        user,
        plotterProfileAction[1] as 'v' | 'k' | 'kc' | 'r' | 'rc',
        plotterProfileAction[2] ?? '',
      );
    }
    const productionCompile = /^p:c:([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionCompile !== null) {
      return this.compileProductionFromUi(
        update,
        user,
        productionCompile[1] ?? '',
      );
    }
    const productionNc = /^p:n:([a-z0-9-]{1,40}):([a-z0-9-]{1,40})$/u.exec(
      callback,
    );
    if (productionNc !== null) {
      return this.generateProductionFromUi(
        update,
        user,
        productionNc[1] ?? '',
        productionNc[2] ?? '',
      );
    }
    const productionStart = /^p:s:(c:)?([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionStart !== null) {
      return this.startProductionFromUi(
        update,
        user,
        productionStart[2] ?? '',
        productionStart[1] === 'c:',
      );
    }
    const productionOperation = /^p:o:(s|c):([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionOperation !== null) {
      return this.updateProductionOperationFromUi(
        update,
        user,
        productionOperation[2] ?? '',
        productionOperation[1] === 'c' ? 'COMPLETE' : 'START',
      );
    }
    const productionReady = /^p:k:(c:)?([a-z0-9-]{1,40}):(\d{1,10})$/u.exec(
      callback,
    );
    if (productionReady !== null) {
      return this.markProductionReadyFromUi(
        update,
        user,
        productionReady[2] ?? '',
        Number(productionReady[3]),
        productionReady[1] === 'c:',
      );
    }
    const productionFinish = /^p:f:([a-z0-9-]{1,40})$/u.exec(callback);
    if (productionFinish !== null) {
      return this.finishProductionFromUi(
        update,
        user,
        productionFinish[1] ?? '',
      );
    }
    if (callback === BOT_CALLBACKS.WORD_GUIDE) {
      // a separate message: the screen the client is on stays as it is
      return {
        chatId: update.chatId,
        text: BOT_MESSAGES.WORD_GUIDE,
        parseMode: 'HTML',
        callbackAnswer: '',
      };
    }
    if (callback === 'event:home') {
      return {
        ...this.screen(update, BOT_MESSAGES.START, createMainMenu(user.role)),
        presentation: 'new-screen',
      };
    }
    const adminDeliveryAction =
      /^d:(p|i|ic|h|hc):([a-z0-9-]{1,40})(?::(\d{1,10}))?$/u.exec(callback);
    if (adminDeliveryAction !== null) {
      if (!(await this.adminGuard.canActivate(user.telegramId))) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      return this.handleAdminDeliveryAction(
        update,
        user,
        (
          {
            p: 'proposal',
            i: 'intake',
            ic: 'intake-confirm',
            h: 'handover',
            hc: 'handover-confirm',
          } as const
        )[adminDeliveryAction[1] as 'p' | 'i' | 'ic' | 'h' | 'hc'],
        adminDeliveryAction[2] ?? '',
        adminDeliveryAction[3] === undefined
          ? undefined
          : Number(adminDeliveryAction[3]),
      );
    }
    const archiveAction = /^a:(d|c|r|rc):([a-z0-9-]{1,40})$/u.exec(callback);
    if (archiveAction !== null) {
      if (!(await this.adminGuard.canActivate(user.telegramId))) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      return this.handleArchiveAction(
        update,
        user,
        archiveAction[1] as 'd' | 'c' | 'r' | 'rc',
        archiveAction[2] ?? '',
      );
    }
    const retryAction =
      /^r:(i|c):(doc|pay|cmp|arc|del|hw|tg|out):([a-z0-9-]{1,40})$/u.exec(
        callback,
      );
    if (retryAction !== null) {
      if (!(await this.adminGuard.canActivate(user.telegramId))) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      return this.handleOperationalRetry(
        update,
        user,
        retryAction[1] as 'i' | 'c',
        retryAction[2] as
          'doc' | 'pay' | 'cmp' | 'arc' | 'del' | 'hw' | 'tg' | 'out',
        retryAction[3] ?? '',
      );
    }
    const deliveryResponse =
      /^delivery:(accept|decline):([a-z0-9-]{1,40}):(\d{1,10})$/u.exec(
        callback,
      );
    if (deliveryResponse !== null) {
      return this.respondToDeliveryFromUi(
        update,
        user,
        deliveryResponse[2] ?? '',
        Number(deliveryResponse[3]),
        deliveryResponse[1] === 'accept' ? 'ACCEPT' : 'DECLINE',
      );
    }
    const deliveryConfirmation = /^delivery:confirm:([a-z0-9-]{1,40})$/u.exec(
      callback,
    );
    if (deliveryConfirmation !== null) {
      return this.confirmDeliveryReceiptFromUi(
        update,
        user,
        deliveryConfirmation[1] ?? '',
      );
    }
    const tariffSelection = /^order:t:([a-z0-9-]{1,40})$/u.exec(callback);
    if (tariffSelection !== null) {
      return this.chooseTariff(update, user, tariffSelection[1] ?? '');
    }
    const mediaSelection = /^order:media:([a-z0-9-]{1,40})$/u.exec(callback);
    if (mediaSelection !== null) {
      return this.chooseMedia(update, user, mediaSelection[1] ?? '');
    }
    const suggestedDeadline =
      /^order:deadline:([a-z0-9-]{1,40}):(\d{10,13})$/u.exec(callback);
    if (suggestedDeadline !== null) {
      return this.acceptSuggestedDeadline(
        update,
        user,
        suggestedDeadline[1] ?? '',
        Number(suggestedDeadline[2]),
      );
    }
    const handwritingSelection = /^order:h:([a-z0-9-]{1,40})$/u.exec(callback);
    if (handwritingSelection !== null) {
      return this.chooseHandwriting(
        update,
        user,
        handwritingSelection[1] ?? '',
      );
    }
    const writingStyleSelection = /^order:ws:(p|c)$/u.exec(callback);
    if (writingStyleSelection !== null) {
      return this.chooseWritingStyle(
        update,
        user,
        writingStyleSelection[1] === 'c'
          ? WritingStyle.CURSIVE
          : WritingStyle.PRINT,
      );
    }
    const toolSelection = /^order:tool:([a-z0-9-]{1,40})$/u.exec(callback);
    if (toolSelection !== null) {
      return this.chooseTool(update, user, toolSelection[1] ?? '');
    }
    if (callback === BOT_CALLBACKS.HANDWRITING_CREATE) {
      return this.startCustomHandwriting(update, user);
    }
    if (callback === BOT_CALLBACKS.HANDWRITING_TEMPLATE) {
      return this.downloadHandwritingTemplate(update, user);
    }
    if (callback === BOT_CALLBACKS.HANDWRITING_TEMPLATE_PRINT) {
      return this.downloadHandwritingTemplate(update, user, 'print');
    }
    if (callback === BOT_CALLBACKS.HANDWRITING_TEMPLATE_CURSIVE) {
      return this.downloadHandwritingTemplate(update, user, 'cursive');
    }
    if (callback === BOT_CALLBACKS.HANDWRITING_UPLOAD) {
      return this.openHandwritingUpload(update, user);
    }
    const customHandwritingCard = /^handwriting:view:([a-z0-9-]{1,40})$/u.exec(
      callback,
    );
    if (customHandwritingCard !== null) {
      return this.showCustomHandwritingCard(
        update,
        user,
        customHandwritingCard[1] ?? '',
      );
    }
    const customHandwritingConfirm =
      /^handwriting:confirm:([a-z0-9-]{1,40})$/u.exec(callback);
    if (customHandwritingConfirm !== null) {
      return this.confirmCustomHandwriting(
        update,
        user,
        customHandwritingConfirm[1] ?? '',
      );
    }
    const customHandwritingRetry =
      /^handwriting:retry:([a-z0-9-]{1,40})$/u.exec(callback);
    if (customHandwritingRetry !== null) {
      return this.retryCustomHandwriting(
        update,
        user,
        customHandwritingRetry[1] ?? '',
      );
    }
    const customHandwritingRename =
      /^handwriting:rename:([a-z0-9-]{1,40})$/u.exec(callback);
    if (customHandwritingRename !== null) {
      return this.renameCustomHandwriting(
        update,
        user,
        customHandwritingRename[1] ?? '',
      );
    }
    const customHandwritingDisable =
      /^handwriting:disable(?::confirm)?:([a-z0-9-]{1,40})$/u.exec(callback);
    if (customHandwritingDisable !== null) {
      if (callback.startsWith('handwriting:disable:confirm:')) {
        return this.disableCustomHandwriting(
          update,
          user,
          customHandwritingDisable[1] ?? '',
        );
      }
      return this.confirmDisableCustomHandwriting(
        update,
        user,
        customHandwritingDisable[1] ?? '',
      );
    }
    const customHandwritingDelete =
      /^handwriting:delete(:confirm)?:([a-z0-9-]{1,40})$/u.exec(callback);
    if (customHandwritingDelete !== null) {
      const profileId = customHandwritingDelete[2] ?? '';
      return customHandwritingDelete[1] === undefined
        ? this.confirmDeleteCustomHandwriting(update, user, profileId)
        : this.deleteCustomHandwriting(update, user, profileId);
    }
    const adminOrders =
      /^admin:orders:(?:(all)|p:(\d{1,5})|v:([a-z0-9]{1,40}))$/u.exec(callback);
    if (adminOrders !== null) {
      if (adminOrders[3] !== undefined) {
        return this.showAdminOrder(update, user, adminOrders[3]);
      }
      let search: string | null = null;
      if (adminOrders[2] !== undefined) {
        const session = await this.getSession(user.id);
        const flow =
          session?.state === BotSessionState.ADMIN_AWAITING_ORDER_SEARCH
            ? this.record(session.flowData)
            : null;
        search = typeof flow?.search === 'string' ? flow.search : null;
      }
      return this.showAdminOrders(
        update,
        user,
        search,
        Number(adminOrders[2] ?? 0),
      );
    }
    const supportTicketAction =
      /^(support:view|support:reply|admin:support:view|admin:support:reply|admin:support:close):([a-z0-9-]{1,40})$/u.exec(
        callback,
      );
    if (supportTicketAction !== null) {
      const action = supportTicketAction[1] ?? '';
      const ticketId = supportTicketAction[2] ?? '';
      if (action.startsWith('admin:')) {
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        if (action === 'admin:support:reply') {
          return this.startAdminSupportReply(update, user, ticketId);
        }
        if (action === 'admin:support:close') {
          return this.closeSupportTicket(update, user, ticketId);
        }
        return this.showAdminSupportTicket(update, user, ticketId);
      }
      if (action === 'support:reply') {
        return this.startUserSupportReply(update, user, ticketId);
      }
      return this.showSupportTicket(update, user, ticketId);
    }
    const supportOrder = /^support:order:([a-z0-9-]{1,40})$/u.exec(callback);
    if (supportOrder !== null) {
      return this.selectSupportOrder(update, user, supportOrder[1] ?? '');
    }
    const adminFontAction =
      /^admin:font:(pdf|ttf|asset|sff):([a-z0-9-]{1,40})$/u.exec(callback);
    if (adminFontAction !== null) {
      if (
        !(await this.adminGuard.canActivate(user.telegramId)) ||
        this.customHandwriting === undefined
      ) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      const action = adminFontAction[1] ?? '';
      const profileId = adminFontAction[2] ?? '';
      if (action === 'pdf') {
        const source = await this.customHandwriting.downloadSource(
          user,
          profileId,
          HandwritingSourceKind.CLIENT_PDF,
        );
        return {
          ...this.screen(
            update,
            '<b>📄 Исходный образец</b>\n\nФайл содержит персональные данные. Используй только утверждённый локальный инструмент и не передавай его внешним сервисам.',
            navigationKeyboard([], `admin:catalog:handwriting:${profileId}`),
          ),
          document: source,
        };
      }
      if (action === 'sff') {
        const asset = await this.customHandwriting.downloadActiveAsset(
          user,
          profileId,
        );
        return {
          ...this.screen(
            update,
            '<b>🧾 Активный шрифт (SFF v1 JSON)</b>\n\nВерсия HandwritingAsset, которую использует compiler.',
            navigationKeyboard([], `admin:catalog:handwriting:${profileId}`),
          ),
          document: asset,
        };
      }
      if (action === 'ttf' || action === 'asset') {
        // Operator fallback is available only for a paid setup.
        const profile = await this.customHandwriting.getForAdmin(
          user,
          profileId,
        );
        if (profile.preparation?.paidAt == null) {
          return this.acknowledge(update, 'Подготовка шрифта ещё не оплачена');
        }
      }
      await this.setSession(
        user.id,
        action === 'ttf'
          ? BotSessionState.ADMIN_HANDWRITING_TTF_UPLOAD
          : BotSessionState.ADMIN_HANDWRITING_ASSET_UPLOAD,
        undefined,
        undefined,
        { profileId },
      );
      return this.screen(
        update,
        action === 'ttf'
          ? '<b>Загрузка TTF</b>\n\nОтправь подготовленный .ttf документом. Он будет проверен и сохранён новой неизменяемой версией; профиль не станет готовым без stroke asset.'
          : '<b>Закрытый импорт траекторий</b>\n\nОтправь проверенный внутренний JSON asset. Это инженерный fallback, недоступный клиенту.',
        navigationKeyboard([], `admin:catalog:handwriting:${profileId}`),
      );
    }
    const paymentAction =
      /^admin:pay:(view|confirm|sconfirm|receipt):([a-z0-9-]{1,40})$/u.exec(
        callback,
      );
    if (paymentAction !== null) {
      if (!(await this.adminGuard.canActivate(user.telegramId))) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      return this.handleAdminPaymentAction(
        update,
        user,
        paymentAction[1] as 'view' | 'confirm' | 'sconfirm' | 'receipt',
        paymentAction[2] ?? '',
      );
    }
    const paymentRejection =
      /^admin:pay:(s?)reject:([uapnt]):([a-z0-9-]{1,40})$/u.exec(callback);
    if (paymentRejection !== null) {
      if (!(await this.adminGuard.canActivate(user.telegramId))) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      return this.rejectAdminPayment(
        update,
        user,
        paymentRejection[3] ?? '',
        paymentRejection[2] ?? '',
        paymentRejection[1] === 's',
      );
    }
    const drawingReview =
      /^admin:draw:([a-z0-9-]{1,40}):(\d{1,4}):(S|D):(S|M|C)$/u.exec(callback);
    if (drawingReview !== null) {
      if (
        !(await this.adminGuard.canActivate(user.telegramId)) ||
        this.drawingAssessments === undefined
      ) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      const analysisId = drawingReview[1] ?? '';
      const analysis = await this.prisma.documentAnalysis.findUnique({
        where: { id: analysisId },
        select: { orderId: true },
      });
      if (analysis === null) throw new NotFoundException();
      await this.drawingAssessments.confirm(
        user,
        analysis.orderId,
        analysisId,
        Number(drawingReview[2]),
        drawingReview[3] === 'D' ? DrawingType.DRAWING : DrawingType.SKETCH,
        drawingReview[4] === 'C'
          ? DrawingComplexity.COMPLEX
          : drawingReview[4] === 'M'
            ? DrawingComplexity.MEDIUM
            : DrawingComplexity.SIMPLE,
        'Подтверждено администратором в очереди оценки',
      );
      return this.screen(
        update,
        '<b>✅ Рисунок оценён</b>\n\nРешение сохранено идемпотентно. После последней оценки клиент получит уведомление.',
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_ORDERS),
      );
    }
    const capacityReview =
      /^admin:cap:([a-z0-9-]{1,40}):(approve|alternative|reject)$/u.exec(
        callback,
      );
    if (capacityReview !== null) {
      if (
        !(await this.adminGuard.canActivate(user.telegramId)) ||
        this.capacity === undefined
      ) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      const request = await this.prisma.capacityReviewRequest.findUnique({
        where: { id: capacityReview[1] ?? '' },
      });
      if (request === null) throw new NotFoundException();
      const action = capacityReview[2];
      if (action === 'approve') {
        await this.capacity.approveReview(
          user,
          request.id,
          request.requestedDeadline,
          'Срок подтверждён администратором',
        );
      } else if (action === 'alternative') {
        await this.capacity.resolveReview(
          user,
          request.id,
          'ALTERNATIVE_PROPOSED',
          new Date(request.requestedDeadline.getTime() + 24 * 60 * 60 * 1_000),
        );
      } else {
        await this.capacity.resolveReview(user, request.id, 'REJECTED');
      }
      return this.screen(
        update,
        '<b>✅ Решение по сроку сохранено</b>\n\nКлиент получил понятное действие для продолжения.',
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_ORDERS),
      );
    }
    const dynamicAdminCallback =
      callback.startsWith('admin:tariff:') ||
      callback.startsWith('admin:tariffs:') ||
      callback.startsWith('admin:pricing:') ||
      callback === BOT_CALLBACKS.ADMIN_PRICING_TARIFFS ||
      callback === BOT_CALLBACKS.ADMIN_PRICING_VALIDITY ||
      callback === BOT_CALLBACKS.ADMIN_PRICING_PREVIEW ||
      callback === BOT_CALLBACKS.ADMIN_PRICING_PUBLISH ||
      callback.startsWith('admin:catalog:') ||
      callback.startsWith('admin:media:');
    if (dynamicAdminCallback) {
      if (!(await this.isPricingAdmin(user))) {
        return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      const adminDynamic = await this.handleAdminDynamicCallback(
        update,
        user,
        callback,
      );
      if (adminDynamic !== null) return adminDynamic;
    }

    switch (callback) {
      case BOT_CALLBACKS.SERVICES:
        return this.screen(
          update,
          BOT_MESSAGES.SERVICES,
          navigationKeyboard([
            [
              {
                text: '✍️ Начать заказ',
                callback_data: BOT_CALLBACKS.NEW_ORDER,
              },
            ],
          ]),
        );
      case BOT_CALLBACKS.PRICING:
        return this.showPublishedTariffs(update);
      case BOT_CALLBACKS.MY_ORDERS:
        return this.showOrders(update, user, 0);
      case BOT_CALLBACKS.MY_HANDWRITINGS:
        return this.showHandwritings(update, user);
      case BOT_CALLBACKS.FAQ:
        return this.showFaq(update);
      case BOT_CALLBACKS.SUPPORT:
        return this.showSupport(update, user);
      case BOT_CALLBACKS.MY_SUPPORT:
        return this.showOwnSupportTickets(update, user);
      case BOT_CALLBACKS.SUPPORT_SELECT_ORDER:
        return this.showSupportOrderSelection(update, user);
      case BOT_CALLBACKS.SUPPORT_CANCEL:
        await this.clearSession(user.id);
        return this.screen(
          update,
          BOT_MESSAGES.CANCEL,
          createMainMenu(user.role),
        );
      case BOT_CALLBACKS.NEW_ORDER:
        return this.startOrder(update, user);
      case BOT_CALLBACKS.ORDER_URGENCY_STANDARD:
        return this.chooseUrgency(update, user, OrderUrgency.STANDARD);
      case BOT_CALLBACKS.ORDER_URGENCY_EXPRESS:
        return this.chooseUrgency(update, user, OrderUrgency.EXPRESS);
      case BOT_CALLBACKS.ORDER_MEDIA_SHEETS:
      case BOT_CALLBACKS.ORDER_MEDIA_NOTEBOOK:
        return this.startOrder(update, user);
      case BOT_CALLBACKS.ORDER_QUOTE_CONFIRM:
        return this.confirmQuote(update, user);
      case BOT_CALLBACKS.ORDER_PAYMENT_BANK:
        return this.choosePaymentMethod(update, user, PaymentMethod.BANK_CARD);
      case BOT_CALLBACKS.ORDER_PAYMENT_USDT:
        return this.choosePaymentMethod(update, user, PaymentMethod.USDT_TRC20);
      case BOT_CALLBACKS.ORDER_STATUS:
      case BOT_CALLBACKS.ORDER_CALCULATE:
        return this.showOrderStatus(update, user);
      case BOT_CALLBACKS.ORDER_CHANGE_TARIFF:
        return this.changeOrderTariff(update, user);
      case BOT_CALLBACKS.ORDER_CHANGE_HANDWRITING:
        return this.changeOrderSelection(update, user, 'handwriting');
      case BOT_CALLBACKS.ORDER_CHANGE_TOOLS:
        return this.changeOrderSelection(update, user, 'tools');
      case BOT_CALLBACKS.ORDER_A3_ACCEPT:
        return this.acceptA3(update, user);
      case BOT_CALLBACKS.ORDER_REPLACE_DOCUMENT:
        return this.replaceDocument(update, user);
      case BOT_CALLBACKS.ORDER_CANCEL_CONFIRM:
        return this.confirmCancel(update, user);
      case BOT_CALLBACKS.ORDER_CANCEL:
        return this.handleCancel(update, user);
      case BOT_CALLBACKS.ORDER_CANCEL_KEEP:
        await this.restoreSessionAfterCancel(user.id);
        return this.reply(update, BOT_MESSAGES.CANCEL);
      case BOT_CALLBACKS.ORDER_BACK_DEADLINE:
        return this.backToDeadline(update, user);
      case BOT_CALLBACKS.ORDER_BACK_URGENCY:
        return this.backToUrgency(update, user);
      case BOT_CALLBACKS.ORDER_BACK_MEDIA:
        return this.backToMedia(update, user);
      case BOT_CALLBACKS.HELP:
        return this.showHelp(update, user);
      case BOT_CALLBACKS.HOME:
        {
          const session = await this.getSession(user.id);
          if (
            session?.state === BotSessionState.AWAITING_SUPPORT_MESSAGE ||
            session?.state === BotSessionState.AWAITING_SUPPORT_REPLY ||
            (session !== null && PAYMENT_CONFIG_STATES.has(session.state))
          ) {
            await this.clearSession(user.id);
          }
        }
        return this.screen(
          update,
          BOT_MESSAGES.START,
          createMainMenu(user.role),
        );
      case BOT_CALLBACKS.ADMIN_OPEN:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }

        return this.screen(update, BOT_MESSAGES.ADMIN, createAdminMenu());
      case BOT_CALLBACKS.ADMIN_PAYMENTS:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showPendingPayments(update);
      case BOT_CALLBACKS.ADMIN_BACK:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }

        return this.screen(
          update,
          BOT_MESSAGES.START,
          createMainMenu(UserRole.ADMIN),
        );
      case BOT_CALLBACKS.ADMIN_PRICING:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.screen(
          update,
          '<b>💳 Тарифы и прайс</b>\n\nНастрой изменения, проверь их целиком и только затем опубликуй для клиентов. История условий сохраняется автоматически.',
          navigationKeyboard(
            [
              [
                {
                  text: '📋 Тарифы каталога',
                  callback_data: BOT_CALLBACKS.ADMIN_TARIFFS,
                },
              ],
              [
                {
                  text: '✏️ Продолжить настройку прайса',
                  callback_data: BOT_CALLBACKS.ADMIN_PRICING_DRAFT,
                },
              ],
            ],
            BOT_CALLBACKS.ADMIN_OPEN,
          ),
        );
      case BOT_CALLBACKS.ADMIN_CATALOG:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showCatalogMenu(update);
      case BOT_CALLBACKS.ADMIN_CATALOG_READINESS:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showCatalogReadiness(update);
      case BOT_CALLBACKS.ADMIN_TARIFFS:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showAdminTariffs(update);
      case BOT_CALLBACKS.ADMIN_PRICING_DRAFT:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showPricingDraft(update, user);
      case BOT_CALLBACKS.ADMIN_ORDERS: {
        // back from an order keeps the search the administrator made
        const session = await this.getSession(user.id);
        const flow =
          session?.state === BotSessionState.ADMIN_AWAITING_ORDER_SEARCH
            ? this.record(session.flowData)
            : null;
        return this.showAdminOrders(
          update,
          user,
          typeof flow?.search === 'string' ? flow.search : null,
          0,
        );
      }
      case BOT_CALLBACKS.ADMIN_COMPILER:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showAdminPlaceholder(
          update,
          '✍️ Компиляция',
          'Компиляция доступна только для подготовленного заказа. Запуск и просмотр результата выполняются из карточки сущности с повторной проверкой статуса.',
        );
      case BOT_CALLBACKS.ADMIN_PRODUCTION:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showProductionQueue(update, user);
      case BOT_CALLBACKS.ADMIN_PLOTTER:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showPlotterProfiles(update, user);
      case BOT_CALLBACKS.ADMIN_ARCHIVE:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showArchives(update, user);
      case BOT_CALLBACKS.ADMIN_DELIVERY:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showDeliveries(update, user);
      case BOT_CALLBACKS.ADMIN_SUPPORT:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showAdminSupport(update, user);
      case BOT_CALLBACKS.ADMIN_SYSTEM:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showSystemStatus(update);
      case BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.showPurgeOwnOrders(update, user);
      case BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS_CONFIRM:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.purgeOwnOrders(update, user);
      default:
        return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    }
  }

  private urgencyFromCallback(callback: string): OrderUrgency | null {
    if (callback === BOT_CALLBACKS.ORDER_URGENCY_STANDARD)
      return OrderUrgency.STANDARD;
    if (callback === BOT_CALLBACKS.ORDER_URGENCY_EXPRESS)
      return OrderUrgency.EXPRESS;
    return null;
  }

  /**
   * An urgency button is stale only when the DB moved on: another order is
   * active, the deadline is gone, or a different urgency is already stored.
   * A mismatching screenMessageId alone is not a reason to drop the choice.
   */
  private async canApplyUrgencyFromStaleScreen(
    user: User,
    session: { state: BotSessionState; orderId: string | null } | null,
    urgency: OrderUrgency,
  ): Promise<boolean> {
    if (this.orders === undefined) return false;
    const draft = await this.orders.findActiveDraft(user.id);
    if (
      draft === null ||
      (draft.status !== OrderStatus.CREATED &&
        draft.status !== OrderStatus.CONFIGURING)
    ) {
      return false;
    }
    if (
      session?.state === BotSessionState.AWAITING_URGENCY &&
      session.orderId === draft.id
    ) {
      return true;
    }
    return (
      draft.requestedDeadline !== null &&
      (draft.urgency === null || draft.urgency === urgency)
    );
  }

  /** Stale order screens resume from DB facts instead of restarting the wizard. */
  private async recoverOrderFlow(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const draft = await this.orders?.findActiveDraft(user.id);
    return draft === null || draft === undefined
      ? this.startOrder(update, user)
      : this.resolveOrderStep(update, user, draft.id);
  }

  private isMutationCallback(callback: string): boolean {
    return (
      callback.startsWith('order:t:') ||
      callback.startsWith('order:h:') ||
      callback.startsWith('order:ws:') ||
      callback.startsWith('order:tool:') ||
      callback.startsWith('order:media:') ||
      callback.startsWith('order:deadline:') ||
      callback.startsWith('order:pay:') ||
      callback.startsWith('p:') ||
      callback.startsWith('pp:kc:') ||
      callback.startsWith('pp:rc:') ||
      callback.startsWith('handwriting:confirm:') ||
      callback.startsWith('handwriting:disable:confirm:') ||
      callback.startsWith('handwriting:delete:confirm:') ||
      callback.startsWith('admin:pay:confirm:') ||
      callback.startsWith('admin:pay:sconfirm:') ||
      callback.startsWith('admin:pay:reject:') ||
      callback.startsWith('admin:pay:sreject:') ||
      callback.startsWith('admin:support:close:') ||
      callback.startsWith('admin:draw:') ||
      callback.startsWith('admin:cap:') ||
      callback.startsWith('admin:media:') ||
      /^admin:tariff:(?:on|off|keep|code|draw):/u.test(callback) ||
      callback === 'admin:tariff:date:confirm' ||
      /^admin:pricing:(?:add|remove-tariff|round):/u.test(callback) ||
      callback === 'admin:pricing:rule:remove' ||
      /^admin:catalog:create:confirm:/u.test(callback) ||
      /^admin:catalog:(?:tool|media):(?:on|off|off-confirm):/u.test(callback) ||
      callback.includes(':confirm') ||
      callback.includes(':publish') ||
      callback.includes(':activate') ||
      callback.includes(':deactivate') ||
      callback.includes(':repair-font:') ||
      callback === BOT_CALLBACKS.ORDER_URGENCY_STANDARD ||
      callback === BOT_CALLBACKS.ORDER_URGENCY_EXPRESS ||
      callback === BOT_CALLBACKS.ORDER_MEDIA_SHEETS ||
      callback === BOT_CALLBACKS.ORDER_MEDIA_NOTEBOOK ||
      callback === BOT_CALLBACKS.ORDER_PAYMENT_BANK ||
      callback === BOT_CALLBACKS.ORDER_PAYMENT_USDT ||
      callback === BOT_CALLBACKS.ORDER_PAYMENT_DONE ||
      callback === BOT_CALLBACKS.ORDER_PAYMENT_TERMS_ACCEPT ||
      callback === BOT_CALLBACKS.ADMIN_PAYCFG_CARD_TOGGLE ||
      callback === BOT_CALLBACKS.ADMIN_PAYCFG_USDT_TOGGLE ||
      callback === BOT_CALLBACKS.ADMIN_PAYCFG_CLEAR ||
      callback === BOT_CALLBACKS.ORDER_A3_ACCEPT ||
      callback === BOT_CALLBACKS.ORDER_REPLACE_DOCUMENT
    );
  }

  private showHelp(update: ParsedBotUpdate, user: User): BotResponse {
    return this.screen(
      update,
      BOT_MESSAGES.HELP,
      navigationKeyboard([
        [
          {
            text: '📝 Как оформить Word',
            callback_data: BOT_CALLBACKS.WORD_GUIDE,
          },
        ],
        [
          {
            text: '📦 Выбрать заказ',
            callback_data: BOT_CALLBACKS.SUPPORT_SELECT_ORDER,
          },
        ],
        [
          {
            text: '✍️ Начать заказ',
            callback_data: BOT_CALLBACKS.NEW_ORDER,
          },
        ],
        [
          {
            text: '💳 Посмотреть тарифы',
            callback_data: BOT_CALLBACKS.PRICING,
          },
        ],
        [
          {
            text: '📜 Правила оплаты',
            callback_data: BOT_CALLBACKS.PAYMENT_RULES,
          },
        ],
        ...(user.role === UserRole.ADMIN
          ? [
              [
                {
                  text: '⚙️ Администрирование',
                  callback_data: BOT_CALLBACKS.ADMIN_OPEN,
                },
              ],
            ]
          : []),
      ]),
    );
  }

  private async showHandwritings(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const [profiles, custom] = await Promise.all([
      this.catalogQuery?.listHandwritingProfiles(user) ?? [],
      this.customHandwriting?.listOwn(user) ?? [],
    ]);
    const preset = profiles.filter((profile) => profile.ownerId === null);
    const lines = [
      '<b>✍️ Шрифты</b>',
      '',
      '<b>Системные шрифты</b>',
      preset.map((profile) => `• ${escapeHtml(profile.name)}`).join('\n'),
      '',
      '<b>Мои шрифты</b>',
      custom.length === 0
        ? 'Пока нет своих шрифтов. Создай первый по печатному PDF-шаблону.'
        : custom
            .map(
              (profile) =>
                `• ${escapeHtml(profile.name)} · ${this.customHandwritingStatus(profile.preparation?.status, profile.status)}`,
            )
            .join('\n'),
      '',
      '<i>После загрузки PDF бот автоматически проверит образцы, построит траектории и покажет результат перед активацией.</i>',
    ];
    return this.screen(
      update,
      lines.join('\n'),
      navigationKeyboard([
        [
          {
            text: '➕ Создать свой шрифт',
            callback_data: BOT_CALLBACKS.HANDWRITING_CREATE,
          },
        ],
        ...custom.map((profile) => [
          {
            text: `👤 ${[...profile.name].slice(0, 36).join('')}`,
            callback_data: `handwriting:view:${profile.id}`,
          },
        ]),
      ]),
    );
  }

  private async startCustomHandwriting(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const blocker = await this.customHandwritingBlocker();
    if (blocker !== null) {
      return this.handwritingSetupUnavailableScreen(update, blocker);
    }
    await this.setSession(
      user.id,
      BotSessionState.CUSTOM_HANDWRITING_WIZARD,
      undefined,
      undefined,
      { step: 'name' },
    );
    return this.screen(
      update,
      '<b>✍️ Создание своего шрифта · 1 из 5</b>\n\nКак назвать шрифт?\n\n<i>Название увидишь только ты. Его можно изменить позже.</i>',
      navigationKeyboard([], BOT_CALLBACKS.MY_HANDWRITINGS),
    );
  }

  private async downloadHandwritingTemplate(
    update: ParsedBotUpdate,
    user: User,
    style?: HandwritingTemplateStyle,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const flow = await this.customHandwritingFlow(user);
    if (flow === null) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    return this.sendHandwritingTemplate(
      update,
      user,
      flow.profileId,
      undefined,
      style,
    );
  }

  /**
   * Step 2 of 5 starts with the style: a «пропись» blank (joined letters
   * for notes, 7 pages) or a print one (6 pages). The choice decides which
   * template is generated; «Прислать ещё раз» asks again.
   */
  private async handwritingStyleScreen(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
    notice?: string,
  ): Promise<BotResponse> {
    await this.setSession(
      user.id,
      BotSessionState.CUSTOM_HANDWRITING_WIZARD,
      undefined,
      undefined,
      { step: 'template', profileId },
    );
    return this.screen(
      update,
      [
        '<b>✍️ Создание своего шрифта · 2 из 5</b>',
        '',
        ...(notice === undefined ? [] : [notice, '']),
        'Каким почерком будет писать шрифт?',
        '',
        '<b>✍️ Пропись</b> — буквы соединены, как в тетради: для конспектов. Шаблон на 7 страниц.',
        '<b>🔤 Печатными</b> — каждая буква отдельно. Шаблон на 6 страниц.',
        '',
        '<i>В обоих есть цифры, латиница и математика: греческие буквы, ∫, ∑, ≈, ∈… Степени и индексы пишутся твоими же цифрами.</i>',
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '✍️ Пропись',
              callback_data: BOT_CALLBACKS.HANDWRITING_TEMPLATE_CURSIVE,
            },
          ],
          [
            {
              text: '🔤 Печатными',
              callback_data: BOT_CALLBACKS.HANDWRITING_TEMPLATE_PRINT,
            },
          ],
        ],
        BOT_CALLBACKS.MY_HANDWRITINGS,
      ),
    );
  }

  /** Wizard steps 2 and 3 keep the profile in the session flow. */
  private async customHandwritingFlow(
    user: User,
  ): Promise<{ profileId: string; step: string } | null> {
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.CUSTOM_HANDWRITING_WIZARD ||
      (flow?.step !== 'template' && flow?.step !== 'upload') ||
      typeof flow.profileId !== 'string'
    ) {
      return null;
    }
    return { profileId: flow.profileId, step: flow.step };
  }

  /**
   * Step 2 of 5: the personal PDF template is sent automatically together
   * with the filling instructions; `templateSentAt` is recorded.
   */
  private async sendHandwritingTemplate(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
    notice?: string,
    style?: HandwritingTemplateStyle,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    if (!this.customHandwriting.engineAvailable()) {
      await this.clearSession(user.id);
      return this.handwritingSetupUnavailableScreen(update, 'engine');
    }
    if (style === undefined) {
      return this.handwritingStyleScreen(update, user, profileId, notice);
    }
    let template: Awaited<
      ReturnType<AutomatedHandwritingService['sendTemplate']>
    >;
    try {
      template = await this.customHandwriting.sendTemplate(
        user,
        profileId,
        style,
      );
    } catch (error) {
      if (
        !(error instanceof ServiceUnavailableException) &&
        !(error instanceof HandwritingWorkerException)
      ) {
        throw error;
      }
      this.logger.warn(
        {
          updateId: update.updateId.toString(),
          actorUserId: user.id,
          profileId,
          errorCode: 'HANDWRITING_TEMPLATE_GENERATION_FAILED',
          ...safeErrorDetails(error),
        },
        'Handwriting template generation failed',
      );
      // Stay on step 2 so «Попробовать ещё раз» can resend the template.
      await this.setSession(
        user.id,
        BotSessionState.CUSTOM_HANDWRITING_WIZARD,
        undefined,
        undefined,
        { step: 'template', profileId },
      );
      return this.screen(
        update,
        '<b>✍️ Не удалось подготовить шаблон</b>\n\nШрифт сохранён, но персональный PDF-шаблон сейчас не сформировался. Попробуй ещё раз через пару минут или напиши в поддержку.',
        navigationKeyboard(
          [
            [
              {
                text: '📄 Попробовать ещё раз',
                callback_data: BOT_CALLBACKS.HANDWRITING_TEMPLATE,
              },
            ],
            [{ text: '💬 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }],
          ],
          BOT_CALLBACKS.MY_HANDWRITINGS,
        ),
      );
    }
    await this.setSession(
      user.id,
      BotSessionState.CUSTOM_HANDWRITING_WIZARD,
      undefined,
      undefined,
      { step: 'template', profileId },
    );
    const fileName = [
      ...template.profileName.replace(/[^\p{L}\p{N}_-]+/gu, '-'),
    ]
      .slice(0, 40)
      .join('')
      .replace(/^-+|-+$/gu, '');
    return {
      ...this.screen(
        update,
        [
          '<b>✍️ Создание своего шрифта · 2 из 5</b>',
          '',
          ...(notice === undefined ? [] : [notice, '']),
          `Отправили персональный PDF-шаблон ${escapeHtml(template.version)} для шрифта «${escapeHtml(template.profileName)}».`,
          '',
          '<b>Как заполнить</b>',
          '1. Распечатай в масштабе 100%, без «подогнать по размеру».',
          '2. Пиши одной тёмной ручкой (синей или чёрной), не карандашом.',
          '3. Один символ в клетке, не касаясь рамки.',
          '4. Не обрезай края и четыре чёрных маркера по углам.',
          `5. Отсканируй все ${style === 'cursive' ? 7 : 6} страниц по порядку в один PDF. На первой странице — два контрольных предложения, их тоже нужно переписать.`,
          '6. На последней странице — набор слов: перепиши их по клеткам так, как пишешь в тетради, своим обычным размером. По ним шрифт научится, как у тебя меняются буквы от слова к слову.',
          '',
          ...(style === 'cursive'
            ? [
                '<b>✍️ Пропись</b>',
                'В клетках «пропись» пиши <b>одну</b> букву так, как пишешь её внутри слова в тетради: с подводом слева и хвостиком вправо. Светлый образец в углу клетки подскажет форму — его не обводи. Пунктир — высота строчной буквы. Строчные — по два раза: две «а» в одном слове не будут одинаковыми. Цифры, латиницу и знаки — печатными, как обычно пишешь в формулах.',
                '',
              ]
            : []),
          `Контрольная сумма: <code>${template.checksum.slice(0, 16)}</code>…`,
          '',
          '<i>Шаблон личный: он привязан к этому шрифту, чужой шаблон бот не примет.</i>',
        ].join('\n'),
        navigationKeyboard([
          [
            {
              text: '📎 Я заполнил — загрузить',
              callback_data: BOT_CALLBACKS.HANDWRITING_UPLOAD,
            },
          ],
          [
            {
              text: '📄 Прислать шаблон ещё раз',
              callback_data: BOT_CALLBACKS.HANDWRITING_TEMPLATE,
            },
          ],
          [{ text: 'Отмена', callback_data: BOT_CALLBACKS.MY_HANDWRITINGS }],
        ]),
      ),
      document: {
        body: template.body,
        filename: `handwriting-template-${fileName === '' ? 'font' : fileName}.pdf`,
      },
    };
  }

  private async openHandwritingUpload(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const flow = await this.customHandwritingFlow(user);
    if (flow === null) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.setSession(
      user.id,
      BotSessionState.CUSTOM_HANDWRITING_WIZARD,
      undefined,
      undefined,
      { step: 'upload', profileId: flow.profileId },
    );
    return this.handwritingUploadScreen(update);
  }

  /** Why a new custom font cannot be started right now, or null. */
  private async customHandwritingBlocker(): Promise<'engine' | 'price' | null> {
    if (this.customHandwriting?.engineAvailable() !== true) return 'engine';
    return (await this.customHandwriting.setupPrice()) === null
      ? 'price'
      : null;
  }

  private handwritingSetupUnavailableScreen(
    update: ParsedBotUpdate,
    reason: 'engine' | 'price' = 'price',
  ): BotResponse {
    return this.screen(
      update,
      `<b>✍️ Подготовка своего шрифта временно недоступна</b>\n\nСейчас мы не принимаем образцы почерка: ${reason === 'engine' ? 'обработка почерка отключена на сервере' : 'цена подготовки не опубликована'}. Попробуй позже или напиши в поддержку.`,
      navigationKeyboard(
        [[{ text: '💬 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }]],
        BOT_CALLBACKS.MY_HANDWRITINGS,
      ),
    );
  }

  /** Step 4 of 5: the template is accepted, the setup must be paid. */
  private handwritingAwaitingPaymentText(
    profileName: string,
    setupPriceKgs: string | null,
  ): string {
    return [
      '<b>✍️ Создание своего шрифта · 4 из 5</b>',
      '',
      `✅ Шаблон «${escapeHtml(profileName)}» принят. Чтобы мы создали шрифт, оплати подготовку${setupPriceKgs === null ? '' : `: ${formatKgs(setupPriceKgs)}`}.`,
      'Оплата — при оформлении заказа с этим шрифтом: подготовка войдёт в счёт один раз.',
      '',
      '<i>Заказ можно оформить после отправки PDF, но производство начнётся только после подтверждения шрифта.</i>',
    ].join('\n');
  }

  private async showCustomHandwritingCard(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const profile = await this.customHandwriting.getOwn(user, profileId);
    const status = this.customHandwritingStatus(
      profile.preparation?.status,
      profile.status,
    );
    const preparationStatus = profile.preparation?.status;
    const paid = profile.preparation?.paidAt != null;
    const setupPriceKgs =
      preparationStatus === HandwritingPreparationStatus.AWAITING_PAYMENT
        ? await this.customHandwriting.setupPrice(profile.id)
        : null;
    const explanation =
      preparationStatus === HandwritingPreparationStatus.PRECHECKING
        ? 'Проверяем шаблон: страницы, контрольные метки и QR-код. Результат придёт сообщением.'
        : preparationStatus === HandwritingPreparationStatus.AWAITING_PAYMENT
          ? `Шаблон принят. Ожидает оплаты подготовки${setupPriceKgs === null ? '' : ` (${formatKgs(setupPriceKgs)})`} — она входит в счёт заказа с этим шрифтом.\n\n<i>Заказ можно оформить после отправки PDF, но производство начнётся только после подтверждения шрифта.</i>`
          : preparationStatus === HandwritingPreparationStatus.AWAITING_UPLOAD
            ? 'Заполни личный PDF-шаблон и загрузи его одним документом.'
            : preparationStatus === HandwritingPreparationStatus.NEEDS_SAMPLES
              ? `Нужен новый читаемый PDF. Открой шаблон, исправь указанные элементы и отправь его повторно.${paid ? ' Повторная загрузка после оплаты бесплатна.' : ''}`
              : preparationStatus === HandwritingPreparationStatus.PENDING ||
                  preparationStatus === HandwritingPreparationStatus.PROCESSING
                ? '⏳ Оплата подтверждена, создаём шрифт: бот выделяет штрихи и строит траектории.'
                : preparationStatus ===
                    HandwritingPreparationStatus.AWAITING_CONFIRMATION
                  ? 'Предварительный результат готов. Посмотри изображение и подтверди его либо отправь образцы повторно.'
                  : preparationStatus ===
                      HandwritingPreparationStatus.AWAITING_OPERATOR_TTF
                    ? 'PDF принят. Оператор готовит TTF в утверждённом инструменте.'
                    : preparationStatus ===
                        HandwritingPreparationStatus.AWAITING_OPERATOR_REVIEW
                      ? 'TTF загружен. Оператор проверяет траектории и тестовый образец.'
                      : preparationStatus ===
                          HandwritingPreparationStatus.FAILED
                        ? paid
                          ? 'Подготовка не завершилась. Свяжитесь с поддержкой — оплата сохранена.'
                          : 'Подготовка не завершилась. Можно безопасно отправить образцы повторно.'
                        : profile.status === HandwritingProfileStatus.ACTIVE
                          ? 'Шрифт готов. Он появится в заказе, когда для custom-шрифтов опубликована цена.'
                          : '<i>Заказ можно оформить после отправки PDF, но производство начнётся только после подтверждения шрифта.</i>';

    const preview =
      preparationStatus === HandwritingPreparationStatus.AWAITING_CONFIRMATION
        ? await this.customHandwriting.previewForUser(user, profileId)
        : null;

    return {
      ...this.screen(
        update,
        [
          `<b>✍️ ${escapeHtml(profile.name)}</b>`,
          '',
          `Статус: ${status}`,
          explanation,
        ].join('\n'),
        navigationKeyboard(
          [
            ...(preparationStatus ===
            HandwritingPreparationStatus.AWAITING_CONFIRMATION
              ? [
                  [
                    {
                      text: '✅ Подтвердить шрифт',
                      callback_data: `handwriting:confirm:${profile.id}`,
                    },
                  ],
                  [
                    {
                      text: '🔄 Пересоздать',
                      callback_data: `handwriting:retry:${profile.id}`,
                    },
                    {
                      text: '👨‍💻 Отправить на проверку',
                      callback_data: BOT_CALLBACKS.SUPPORT,
                    },
                  ],
                ]
              : []),
            ...(preparationStatus ===
            HandwritingPreparationStatus.AWAITING_PAYMENT
              ? [
                  [
                    {
                      text: '🛒 Оформить заказ',
                      callback_data: BOT_CALLBACKS.NEW_ORDER,
                    },
                  ],
                  [
                    {
                      text: '📎 Заменить PDF',
                      callback_data: `handwriting:retry:${profile.id}`,
                    },
                  ],
                ]
              : []),
            ...((
              [
                HandwritingPreparationStatus.AWAITING_UPLOAD,
                HandwritingPreparationStatus.NEEDS_SAMPLES,
                HandwritingPreparationStatus.FAILED,
              ] as HandwritingPreparationStatus[]
            ).includes(
              preparationStatus ?? HandwritingPreparationStatus.AWAITING_UPLOAD,
            ) &&
            !(preparationStatus === HandwritingPreparationStatus.FAILED && paid)
              ? [
                  [
                    {
                      text: '📎 Загрузить образцы',
                      callback_data: `handwriting:retry:${profile.id}`,
                    },
                  ],
                ]
              : []),
            [
              {
                text: '✏️ Переименовать',
                callback_data: `handwriting:rename:${profile.id}`,
              },
            ],
            ...(profile.status === HandwritingProfileStatus.ACTIVE
              ? [
                  [
                    {
                      text: '⏸ Отключить',
                      callback_data: `handwriting:disable:${profile.id}`,
                    },
                  ],
                ]
              : []),
            [
              {
                text: '🗑 Удалить шрифт',
                callback_data: `handwriting:delete:${profile.id}`,
              },
            ],
          ],
          BOT_CALLBACKS.MY_HANDWRITINGS,
        ),
      ),
      ...(preview === null ? {} : { document: preview }),
    };
  }

  private async confirmCustomHandwriting(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    await this.customHandwriting.confirm(user, profileId);
    return this.screen(
      update,
      '<b>✅ Шрифт подтверждён</b>\n\nОн активирован и доступен только тебе. Ожидавшие его заказы разблокированы, но производство не запускается автоматически.',
      navigationKeyboard([], BOT_CALLBACKS.MY_HANDWRITINGS),
    );
  }

  private async retryCustomHandwriting(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const profile = await this.customHandwriting.getOwn(user, profileId);
    if (
      profile.preparation?.paidAt == null &&
      (await this.customHandwriting.setupPrice(profile.id)) === null
    ) {
      return this.handwritingSetupUnavailableScreen(update);
    }
    if (profile.preparation?.templateSentAt == null) {
      // Older sessions: the template was never sent → send it, back to step 2.
      return this.sendHandwritingTemplate(update, user, profile.id);
    }
    await this.setSession(
      user.id,
      BotSessionState.CUSTOM_HANDWRITING_WIZARD,
      undefined,
      undefined,
      { step: 'upload', profileId },
    );
    return this.handwritingUploadScreen(update);
  }

  private async renameCustomHandwriting(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    await this.customHandwriting.getOwn(user, profileId);
    await this.setSession(
      user.id,
      BotSessionState.CUSTOM_HANDWRITING_WIZARD,
      undefined,
      undefined,
      { step: 'rename', profileId },
    );
    return this.screen(
      update,
      '<b>✍️ Новое название</b>\n\nВведи от 1 до 60 символов. Владение и готовый asset не изменятся.',
      navigationKeyboard([], `handwriting:view:${profileId}`),
    );
  }

  private async confirmDisableCustomHandwriting(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    await this.customHandwriting.getOwn(user, profileId);
    return this.screen(
      update,
      '<b>🔐 Отключить шрифт?</b>\n\nШрифт перестанет появляться в новых заказах. Старые заказы и их snapshots не изменятся.',
      navigationKeyboard(
        [
          [
            {
              text: '⏸ Отключить',
              callback_data: `handwriting:disable:confirm:${profileId}`,
            },
          ],
        ],
        `handwriting:view:${profileId}`,
      ),
    );
  }

  private async disableCustomHandwriting(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    await this.customHandwriting.disable(user, profileId);
    return this.screen(
      update,
      '<b>✅ Шрифт отключён</b>\n\nОн скрыт из новых заказов. История сохранена.',
      navigationKeyboard([], BOT_CALLBACKS.MY_HANDWRITINGS),
    );
  }

  private async confirmDeleteCustomHandwriting(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const profile = await this.customHandwriting.getOwn(user, profileId);
    return this.screen(
      update,
      [
        '<b>🗑 Удалить шрифт?</b>',
        '',
        `Шрифт «${escapeHtml(profile.name)}» и загруженные образцы будут удалены. Вернуть их нельзя.`,
        'Выполненные заказы не изменятся. В неоформленных заказах шрифт нужно будет выбрать заново.',
        ...(profile.preparation?.paidAt == null
          ? []
          : [
              '',
              '⚠️ Подготовка этого шрифта оплачена. На новый шрифт оплата не переносится.',
            ]),
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '🗑 Да, удалить навсегда',
              callback_data: `handwriting:delete:confirm:${profileId}`,
            },
          ],
        ],
        `handwriting:view:${profileId}`,
      ),
    );
  }

  private async deleteCustomHandwriting(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    try {
      await this.customHandwriting.deleteOwn(user, profileId);
    } catch (error) {
      const reason = !(error instanceof ConflictException)
        ? null
        : error.message === HANDWRITING_DELETE_IN_ORDER
          ? 'Этот шрифт используется в заказе, который ещё не завершён. Заверши или отмени заказ — после этого шрифт можно удалить.'
          : error.message === HANDWRITING_DELETE_PROCESSING
            ? 'Сейчас бот создаёт этот шрифт. Подожди несколько минут и попробуй снова.'
            : null;
      if (reason === null) throw error;
      return this.screen(
        update,
        `<b>⚠️ Шрифт пока нельзя удалить</b>\n\n${reason}`,
        navigationKeyboard([], `handwriting:view:${profileId}`),
      );
    }
    const session = await this.getSession(user.id);
    if (
      session?.state === BotSessionState.CUSTOM_HANDWRITING_WIZARD &&
      this.record(session.flowData)?.profileId === profileId
    ) {
      await this.clearSession(user.id);
    }
    return this.screen(
      update,
      '<b>✅ Шрифт удалён</b>\n\nЗагруженные образцы тоже удалены.',
      navigationKeyboard([], BOT_CALLBACKS.MY_HANDWRITINGS),
    );
  }

  private handwritingUploadScreen(update: ParsedBotUpdate): BotResponse {
    return this.screen(
      update,
      '<b>✍️ Создание своего шрифта · 3 из 5</b>\n\nОтправь заполненный PDF-шаблон одним документом. Максимум 20 МБ и 20 страниц; края и контрольные метки должны быть видны.\n\n<i>Образец хранится приватно по сроку retention и не используется для обучения.</i>',
      navigationKeyboard(
        [
          [
            {
              text: '📄 Прислать шаблон ещё раз',
              callback_data: BOT_CALLBACKS.HANDWRITING_TEMPLATE,
            },
          ],
        ],
        BOT_CALLBACKS.MY_HANDWRITINGS,
      ),
    );
  }

  private customHandwritingStatus(
    preparation: HandwritingPreparationStatus | undefined,
    profile: HandwritingProfileStatus,
  ): string {
    if (profile === HandwritingProfileStatus.INACTIVE) return 'отключён';
    switch (preparation) {
      case HandwritingPreparationStatus.AWAITING_UPLOAD:
        return 'нужны образцы';
      case HandwritingPreparationStatus.PRECHECKING:
        return 'проверяем шаблон';
      case HandwritingPreparationStatus.AWAITING_PAYMENT:
        return 'ожидает оплаты подготовки';
      case HandwritingPreparationStatus.AWAITING_CONFIRMATION:
        return 'ожидает подтверждения';
      case HandwritingPreparationStatus.AWAITING_OPERATOR_TTF:
        return 'TTF готовится';
      case HandwritingPreparationStatus.AWAITING_OPERATOR_REVIEW:
        return 'проверяется оператором';
      case HandwritingPreparationStatus.PENDING:
      case HandwritingPreparationStatus.PROCESSING:
        return 'создаём шрифт';
      case HandwritingPreparationStatus.NEEDS_SAMPLES:
        return 'нужны новые образцы';
      case HandwritingPreparationStatus.FAILED:
        return 'нужна повторная загрузка';
      case HandwritingPreparationStatus.COMPLETED:
        return 'готов';
      default:
        return profile === HandwritingProfileStatus.ACTIVE
          ? 'готов'
          : 'создаётся';
    }
  }

  private showFaq(update: ParsedBotUpdate): BotResponse {
    return this.screen(
      update,
      [
        '<b>💬 Частые вопросы</b>',
        '',
        '<b>Какие файлы принимаются?</b>',
        'Один исправный DOCX на заказ. PDF и изображения как исходный документ не принимаются.',
        '',
        '<b>Можно писать в моей тетради?</b>',
        'Да, если этот носитель доступен в каталоге. Передачу тетради согласуем отдельно.',
        '',
        '<b>Можно выбрать ручку и шрифт?</b>',
        'Да. Бот предложит только доступные инструменты и готовые шрифты после анализа документа.',
        '',
        '<b>Как считается цена?</b>',
        'По опубликованному прайсу: тариф, страницы, реально найденные категории, инструменты, рисунки и носитель. Итог виден до оплаты.',
        '',
        '<b>Сколько занимает заказ?</b>',
        'Желаемый срок проверяется по загрузке производства. Мы не обещаем дату до подтверждения.',
        '',
        '<b>Можно изменить оплаченный заказ?</b>',
        'Самостоятельно — нет. Обратитесь в поддержку: изменение может потребовать нового расчёта.',
      ].join('\n'),
      navigationKeyboard([
        [
          {
            text: '📞 Поддержка',
            callback_data: BOT_CALLBACKS.SUPPORT,
          },
        ],
      ]),
    );
  }

  private async showSupport(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_SUPPORT_MESSAGE,
      undefined,
      undefined,
      { step: 'new' },
    );
    return this.screen(
      update,
      '<b>📞 Поддержка</b>\n\nОпиши вопрос одним сообщением. Если вопрос относится к заказу, укажи его публичный номер в тексте.\n\nНе отправляй пароли, SMS-коды и данные карты.',
      navigationKeyboard([
        [
          {
            text: '📋 Мои обращения',
            callback_data: BOT_CALLBACKS.MY_SUPPORT,
          },
        ],
        [
          {
            text: '✖️ Отменить обращение',
            callback_data: BOT_CALLBACKS.SUPPORT_CANCEL,
          },
        ],
      ]),
    );
  }

  private async showOwnSupportTickets(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.support === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    await this.clearSession(user.id);
    const tickets = await this.support.listOwn(user);
    return this.screen(
      update,
      [
        '<b>📋 Мои обращения</b>',
        '',
        ...(tickets.length === 0
          ? ['Обращений пока нет.']
          : tickets.map(
              (ticket) =>
                `• <code>${escapeHtml(ticket.publicId)}</code> · ${this.supportStatus(ticket.status)}`,
            )),
      ].join('\n'),
      navigationKeyboard([
        ...tickets.map((ticket) => [
          {
            text: `${ticket.publicId} · ${this.supportStatus(ticket.status)}`,
            callback_data: `support:view:${ticket.id}`,
          },
        ]),
        [{ text: '➕ Новое обращение', callback_data: BOT_CALLBACKS.SUPPORT }],
      ]),
    );
  }

  private async showSupportOrderSelection(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const orders = await this.prisma.order.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, publicId: true, status: true },
    });
    return this.screen(
      update,
      '<b>📦 Выбери заказ</b>\n\nПосле выбора опиши вопрос одним сообщением.',
      navigationKeyboard(
        orders.map((order) => [
          {
            text: `${order.publicId.slice(0, 8)} · ${this.orderStatus(order.status)}`,
            callback_data: `support:order:${order.id}`,
          },
        ]),
        BOT_CALLBACKS.SUPPORT,
      ),
    );
  }

  private async selectSupportOrder(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      select: { publicId: true },
    });
    if (order === null)
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_SUPPORT_MESSAGE,
      undefined,
      undefined,
      { step: 'new', orderId },
    );
    return this.screen(
      update,
      `<b>📞 Поддержка по заказу</b>\n\nЗаказ: <code>${escapeHtml(order.publicId)}</code>\nОпиши вопрос одним сообщением. Не отправляй пароли, SMS-коды и данные карты.`,
      navigationKeyboard([
        [{ text: '✖️ Отменить', callback_data: BOT_CALLBACKS.SUPPORT_CANCEL }],
      ]),
    );
  }

  private async showSupportTicket(
    update: ParsedBotUpdate,
    user: User,
    ticketId: string,
  ): Promise<BotResponse> {
    if (this.support === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    const ticket = await this.support.getOwn(user, ticketId);
    return this.screen(
      update,
      [
        `<b>📞 ${escapeHtml(ticket.publicId)}</b>`,
        `Статус: ${this.supportStatus(ticket.status)}`,
        '',
        ...ticket.messages.map(
          (message) =>
            `<b>${message.authorKind === 'ADMIN' ? 'Поддержка' : 'Вы'}:</b> ${escapeHtml(message.text)}`,
        ),
      ].join('\n'),
      navigationKeyboard(
        ticket.status === SupportTicketStatus.CLOSED
          ? []
          : [
              [
                {
                  text: '↩️ Ответить',
                  callback_data: `support:reply:${ticket.id}`,
                },
              ],
            ],
        BOT_CALLBACKS.MY_SUPPORT,
      ),
    );
  }

  private async startUserSupportReply(
    update: ParsedBotUpdate,
    user: User,
    ticketId: string,
  ): Promise<BotResponse> {
    if (this.support === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    const ticket = await this.support.getOwn(user, ticketId);
    if (ticket.status === SupportTicketStatus.CLOSED) {
      return this.acknowledge(update, 'Обращение уже закрыто.');
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_SUPPORT_MESSAGE,
      undefined,
      undefined,
      { step: 'reply', ticketId },
    );
    return this.screen(
      update,
      `<b>↩️ Ответ в ${escapeHtml(ticket.publicId)}</b>\n\nОтправь одно текстовое сообщение.`,
      navigationKeyboard(
        [
          [
            {
              text: '✖️ Отменить',
              callback_data: BOT_CALLBACKS.SUPPORT_CANCEL,
            },
          ],
        ],
        `support:view:${ticket.id}`,
      ),
    );
  }

  private async showAdminSupportTicket(
    update: ParsedBotUpdate,
    admin: User,
    ticketId: string,
  ): Promise<BotResponse> {
    if (this.support === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    const ticket = await this.support.getForAdmin(admin, ticketId);
    return this.screen(
      update,
      [
        `<b>📩 ${escapeHtml(ticket.publicId)}</b>`,
        `Клиент: <code>${escapeHtml(ticket.userId.slice(-8))}</code>`,
        `Заказ: ${ticket.order === null ? 'не указан' : `<code>${escapeHtml(ticket.order.publicId)}</code>`}`,
        `Статус: ${this.supportStatus(ticket.status)}`,
        '',
        ...ticket.messages.map(
          (message) =>
            `<b>${message.authorKind === 'ADMIN' ? 'Администратор' : 'Клиент'}:</b> ${escapeHtml(message.text)}`,
        ),
      ].join('\n'),
      navigationKeyboard(
        [
          ...(ticket.status === SupportTicketStatus.CLOSED
            ? []
            : [
                [
                  {
                    text: '↩️ Ответить',
                    callback_data: `admin:support:reply:${ticket.id}`,
                  },
                ],
                [
                  {
                    text: '✅ Закрыть обращение',
                    callback_data: `admin:support:close:${ticket.id}`,
                  },
                ],
              ]),
          [copyButton('📋 Скопировать номер', ticket.publicId)],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async showAdminSupport(
    update: ParsedBotUpdate,
    admin: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(admin.telegramId)) ||
      this.support === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const tickets = await this.support.listForAdmin(admin);
    return this.screen(
      update,
      tickets.length === 0
        ? '<b>💬 Поддержка</b>\n\nОткрытых обращений нет.'
        : [
            '<b>💬 Поддержка</b>',
            '',
            ...tickets.map(
              (ticket) =>
                `${escapeHtml(ticket.publicId)} · ${this.supportStatus(ticket.status)}${ticket.order?.publicId === undefined ? '' : ` · заказ ${escapeHtml(ticket.order.publicId)}`}`,
            ),
          ].join('\n'),
      navigationKeyboard(
        tickets.map((ticket) => [
          {
            text: `${ticket.publicId} · ${this.supportStatus(ticket.status)}`,
            callback_data: `admin:support:view:${ticket.id}`,
          },
        ]),
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async startAdminSupportReply(
    update: ParsedBotUpdate,
    admin: User,
    ticketId: string,
  ): Promise<BotResponse> {
    if (this.support === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    const ticket = await this.support.getForAdmin(admin, ticketId);
    if (ticket.status === SupportTicketStatus.CLOSED) {
      return this.acknowledge(update, 'Обращение уже закрыто.');
    }
    await this.setSession(
      admin.id,
      BotSessionState.AWAITING_SUPPORT_REPLY,
      undefined,
      undefined,
      { ticketId },
    );
    return this.screen(
      update,
      `<b>↩️ Ответ в ${escapeHtml(ticket.publicId)}</b>\n\nСледующее сообщение будет сохранено и доставлено клиенту.`,
      navigationKeyboard([], `admin:support:view:${ticket.id}`),
    );
  }

  private async closeSupportTicket(
    update: ParsedBotUpdate,
    admin: User,
    ticketId: string,
  ): Promise<BotResponse> {
    if (this.support === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    await this.support.close(admin, ticketId);
    return this.showAdminSupportTicket(update, admin, ticketId);
  }

  private supportStatus(status: SupportTicketStatus): string {
    if (status === SupportTicketStatus.CLOSED) return 'закрыто';
    if (status === SupportTicketStatus.WAITING_FOR_USER)
      return 'ждёт ответа клиента';
    if (status === SupportTicketStatus.WAITING_FOR_ADMIN)
      return 'ждёт поддержки';
    return 'открыто';
  }

  private async showPublishedTariffs(
    update: ParsedBotUpdate,
  ): Promise<BotResponse> {
    const tariffs = (await this.catalogQuery?.listPublishedTariffs()) ?? [];
    if (tariffs.length === 0) {
      return this.screen(
        update,
        `<b>💳 Тарифы и цены</b>\n\n${BOT_MESSAGES.PRICING}\n\nТочная цена появляется только после анализа DOCX и выбора доступных параметров.`,
        navigationKeyboard([
          [
            {
              text: '🔄 Обновить',
              callback_data: BOT_CALLBACKS.PRICING,
            },
          ],
        ]),
      );
    }
    const text = [
      '<b>💳 Действующие тарифы</b>',
      '',
      ...tariffs.flatMap((version) => {
        const included = formatIncludedDrawings(version.includedDrawingCount);
        return [
          `<b>${escapeHtml(version.displayName)}</b> · ${formatKgs(version.pricePerPageKgs)}/страница`,
          escapeHtml(version.description),
          ...(version.includedDrawingCount === 0
            ? ['Графические объекты оплачиваются отдельно.']
            : // The approved descriptions already state the allowance.
              version.description.includes(included)
              ? []
              : [`${included} любого типа.`]),
          version.drawingPricePerExtraKgs === undefined
            ? ''
            : `Сверх лимита: +${version.drawingPricePerExtraKgs} сом за объект независимо от сложности.`,
          '',
        ];
      }),
      '',
      'Итог зависит от анализа DOCX, носителя и выбранных параметров. Цена на экране не является финальным счётом.',
    ].join('\n');
    return this.screen(
      update,
      text,
      navigationKeyboard([
        [
          {
            text: '✍️ Рассчитать заказ',
            callback_data: BOT_CALLBACKS.NEW_ORDER,
          },
        ],
      ]),
    );
  }

  private async showOrders(
    update: ParsedBotUpdate,
    user: User,
    page: number,
  ): Promise<BotResponse> {
    const pageSize = 5;
    const safePage = Number.isSafeInteger(page) && page >= 0 ? page : 0;
    const [orders, count] = await Promise.all([
      this.prisma.order.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        skip: safePage * pageSize,
        take: pageSize,
        include: {
          invoices: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
      }),
      this.prisma.order.count({ where: { userId: user.id } }),
    ]);
    if (orders.length === 0 && safePage === 0) {
      return this.screen(
        update,
        '<b>📦 Мои заказы</b>\n\nУ вас пока нет заказов. Создайте черновик, укажите параметры и загрузите DOCX.',
        navigationKeyboard([
          [
            {
              text: '✍️ Начать заказ',
              callback_data: BOT_CALLBACKS.NEW_ORDER,
            },
          ],
        ]),
      );
    }
    const rows = orders.map((order) => [
      {
        text: `${this.orderStatus(order.status)} · ${formatAdminDate(order.createdAt)} · ${order.publicId.slice(0, 8)}`,
        callback_data: `order:v:${order.id}`,
      },
    ]);
    const pages = Math.max(1, Math.ceil(count / pageSize));
    const pager = [];
    if (safePage > 0) {
      pager.push({ text: '⬅️', callback_data: `orders:p:${safePage - 1}` });
    }
    if (safePage + 1 < pages) {
      pager.push({ text: '➡️', callback_data: `orders:p:${safePage + 1}` });
    }
    if (pager.length > 0) rows.push(pager);
    return this.screen(
      update,
      `<b>📦 Мои заказы</b>\n\nСтраница ${safePage + 1} из ${pages}. Откройте заказ, чтобы увидеть актуальное состояние и следующий шаг.`,
      navigationKeyboard(rows),
    );
  }

  private async showOrderCard(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    if (this.orders === undefined)
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    const summary = await this.orders.getSummary(user, orderId);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      include: {
        tariffVersion: true,
        selectedMediaType: true,
        handwritingProfile: true,
        invoices: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            paymentAttempts: { orderBy: { createdAt: 'desc' }, take: 1 },
          },
        },
        deliveries: {
          where: { type: 'FINAL_DELIVERY' },
          orderBy: { updatedAt: 'desc' },
          take: 1,
          include: {
            proposals: {
              where: { status: 'PROPOSED' },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });
    if (order === null) throw new ForbiddenException();
    const invoice = order.invoices[0];
    const paymentAttempt = invoice?.paymentAttempts[0];
    const visibleStatus =
      paymentAttempt?.status === 'UNDER_REVIEW'
        ? 'Проверяем оплату'
        : this.orderStatus(summary.status);
    const editable =
      summary.status === 'CREATED' || summary.status === 'CONFIGURING';
    const quote = editable ? await this.findOfferedQuote(user, orderId) : null;
    const session = editable ? await this.getSession(user.id) : null;
    const pricingStep = {
      quote,
      capacityReview:
        session?.state === BotSessionState.AWAITING_CAPACITY_REVIEW &&
        session.orderId === orderId,
      readyForPricing:
        editable &&
        quote === null &&
        (await this.isReadyForPricing(orderId, summary)),
    };
    const text = [
      '<b>📦 Заказ</b>',
      '',
      `Номер: <code>${escapeHtml(summary.publicId)}</code>`,
      `Создан: ${formatBishkekDate(order.createdAt)}`,
      `Статус: ${visibleStatus}`,
      `Тариф: ${order.tariffVersion === null ? 'ещё не выбран' : escapeHtml(order.tariffVersion.displayName)}`,
      `Носитель: ${order.selectedMediaType === null ? 'ещё не выбран' : escapeHtml(order.selectedMediaType.displayName)}`,
      `Шрифт: ${order.handwritingProfile === null ? 'ещё не выбран' : escapeHtml(order.handwritingProfile.name)}`,
      `Файл: ${summary.fileName === null ? 'ещё не загружен' : escapeHtml(summary.fileName)}`,
      `Объём: ${summary.pageCount === null ? 'ещё не определён' : `${summary.pageCount} стр.`}`,
      `Срок: ${summary.requestedDeadline === null ? 'ещё не выбран' : formatBishkekDate(summary.requestedDeadline)}`,
      `Обработка: ${summary.urgency === null ? 'ещё не выбрана' : summary.urgency === 'EXPRESS' ? 'Express' : 'Standard'}`,
      `Сумма: ${invoice !== undefined ? formatKgs(invoice.amountKgs) : quote !== null ? `${formatKgs(quote.totalKgs)} (расчёт действует до ${formatBishkekDate(quote.expiresAt)})` : 'ещё не рассчитана'}`,
      ...(invoice === undefined
        ? []
        : [`Счёт: <code>${escapeHtml(invoice.publicId)}</code>`]),
      '',
      this.orderNextStep(summary, pricingStep),
    ].join('\n');
    const actionRows: BotInlineKeyboard['inline_keyboard'] = [];
    if (editable) {
      // Every resume button goes through the DB-driven resolver.
      actionRows.push([
        {
          text:
            summary.analysisStatus === 'PENDING' ||
            summary.analysisStatus === 'PROCESSING'
              ? 'Проверить анализ'
              : summary.analysisStatus === 'FAILED'
                ? '📎 Заменить DOCX'
                : pricingStep.capacityReview
                  ? '🔄 Проверить решение'
                  : quote !== null
                    ? '🧾 Открыть расчёт'
                    : pricingStep.readyForPricing
                      ? '🧾 Рассчитать стоимость'
                      : 'Продолжить оформление',
          callback_data:
            summary.analysisStatus === 'FAILED'
              ? `order:redoc:${orderId}`
              : `order:continue:${orderId}`,
        },
      ]);
    } else if (summary.status === 'AWAITING_PAYMENT') {
      actionRows.push([
        {
          text: 'Открыть оплату',
          callback_data: `order:pay:${orderId}`,
        },
      ]);
    } else if (
      summary.status === 'WAITING_FOR_HANDWRITING' &&
      summary.handwritingProfileId !== null
    ) {
      actionRows.push([
        {
          text: 'Статус моего шрифта',
          callback_data: `handwriting:view:${summary.handwritingProfileId}`,
        },
      ]);
    } else if (summary.status === 'READY') {
      const delivery = order.deliveries[0];
      const proposal = delivery?.proposals[0];
      if (proposal !== undefined) {
        actionRows.push([
          {
            text: '✅ Принять время выдачи',
            callback_data: `delivery:accept:${proposal.id}:${proposal.version}`,
          },
          {
            text: 'Предложить другое',
            callback_data: `delivery:decline:${proposal.id}:${proposal.version}`,
          },
        ]);
      } else if (delivery?.status === 'HANDED_OVER') {
        actionRows.push([
          {
            text: '✅ Подтвердить получение',
            callback_data: `delivery:confirm:${delivery.id}`,
          },
        ]);
      } else {
        actionRows.push([
          {
            text: '🔄 Проверить выдачу',
            callback_data: `order:v:${orderId}`,
          },
        ]);
      }
    } else if (
      summary.status === 'PAID' ||
      summary.status === 'QUEUED' ||
      summary.status === 'IN_PRODUCTION'
    ) {
      actionRows.push([
        {
          text: '🔄 Обновить статус',
          callback_data: `order:v:${orderId}`,
        },
      ]);
    }
    if (summary.analysisStatus === 'COMPLETED' && this.orderPreview) {
      actionRows.push([
        {
          text: '👁 Пример страницы',
          callback_data: `order:preview:${orderId}`,
        },
      ]);
    }
    return this.screen(
      update,
      text,
      navigationKeyboard(
        [
          [copyButton('📋 Скопировать номер заказа', summary.publicId)],
          ...(invoice === undefined
            ? []
            : [[copyButton('📋 Скопировать номер счёта', invoice.publicId)]]),
          ...actionRows,
          [
            {
              text: '📞 Поддержка',
              callback_data: BOT_CALLBACKS.SUPPORT,
            },
          ],
        ],
        BOT_CALLBACKS.MY_ORDERS,
      ),
    );
  }

  /** All parameters are filled: only reserve + quote remain (resolver step 10). */
  private async isReadyForPricing(
    orderId: string,
    summary: OrderSummaryView,
  ): Promise<boolean> {
    if (
      summary.tariffVersionId === null ||
      summary.mediaTypeId === null ||
      summary.handwritingProfileId === null ||
      summary.requestedDeadline === null ||
      summary.urgency === null ||
      summary.analysisStatus !== 'COMPLETED' ||
      (summary.hasA3 && !summary.a3Accepted)
    ) {
      return false;
    }
    const analysis = await this.prisma.documentAnalysis.findFirst({
      where: {
        orderId,
        status: 'COMPLETED',
        orderFile: { isCurrent: true },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        contentSummary: true,
        warnings: true,
        drawingAssessments: { select: { status: true } },
        toolSelections: { select: { category: true } },
      },
    });
    if (analysis === null) return false;
    if (blockingAnalysisWarnings(analysis.warnings).length > 0) {
      return false;
    }
    const content = this.record(analysis.contentSummary);
    const categories = Array.isArray(content?.contentCategories)
      ? content.contentCategories
      : [];
    // pictures do not wait for anyone: the tariff counts them
    return (
      categories.length > 0 &&
      categories.every((category) =>
        analysis.toolSelections.some(
          (selection) => selection.category === category,
        ),
      )
    );
  }

  private async continueOrder(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    if (this.orders === undefined)
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    const summary = await this.orders.getSummary(user, orderId);
    if (summary.status === 'AWAITING_PAYMENT') {
      return this.resumePayment(update, user, orderId);
    }
    if (summary.status !== 'CREATED' && summary.status !== 'CONFIGURING') {
      return this.showOrderCard(update, user, orderId);
    }
    return this.resolveOrderStep(update, user, orderId, summary);
  }

  private async resumePayment(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    const blocked = await this.blockPaymentWithoutAnalysis(
      update,
      user,
      orderId,
    );
    if (blocked !== null) return blocked;
    const invoice = await this.prisma.invoice.findFirst({
      where: {
        orderId,
        order: { userId: user.id, status: 'AWAITING_PAYMENT' },
        status: { in: ['DRAFT', 'ISSUED'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (invoice === null) return this.showOrderCard(update, user, orderId);
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_PAYMENT_METHOD,
      orderId,
      undefined,
      {},
    );
    if (invoice.paymentMethod !== null) {
      return this.choosePaymentMethod(update, user, invoice.paymentMethod);
    }
    return this.paymentMethodScreen(update, user, invoice);
  }

  private showCatalogMenu(update: ParsedBotUpdate): BotResponse {
    return this.screen(
      update,
      '<b>🧰 Каталог</b>\n\nВыберите тип сущности. В карточках доступны фактический статус, технический ID и допустимые действия.',
      navigationKeyboard(
        [
          [
            {
              text: '💳 Тарифы',
              callback_data: BOT_CALLBACKS.ADMIN_TARIFFS,
            },
          ],
          [
            {
              text: '🖊 Инструменты',
              callback_data: 'admin:catalog:tools',
            },
          ],
          [
            {
              text: '📄 Носители',
              callback_data: 'admin:catalog:media',
            },
          ],
          [
            {
              text: '✍️ Профили почерка',
              callback_data: 'admin:catalog:handwriting',
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async showAdminTools(
    update: ParsedBotUpdate,
    page = 0,
  ): Promise<BotResponse> {
    const result = (await this.catalogQuery?.listAdminTools(page)) ?? [];
    const tools = result.slice(0, 8);
    return this.screen(
      update,
      tools.length === 0
        ? '<b>🖊 Инструменты</b>\n\nИнструментов пока нет. Создайте первый через мастер.'
        : '<b>🖊 Инструменты</b>\n\n🟢 активен · ⚪ неактивен. В заказ попадают только активные инструменты с опубликованным правилом цены.',
      navigationKeyboard(
        [
          ...tools.map((tool) => [
            {
              text: `${tool.isActive ? '🟢' : '⚪'} ${tool.displayName}`,
              callback_data: `admin:catalog:tool:${tool.id}`,
            },
          ]),
          ...this.adminPaginationRows('tools', page, result.length > 8),
          [
            {
              text: '➕ Создать инструмент',
              callback_data: 'admin:catalog:create:tool',
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_CATALOG,
      ),
    );
  }

  private async showAdminMedia(
    update: ParsedBotUpdate,
    page = 0,
  ): Promise<BotResponse> {
    const result = (await this.catalogQuery?.listAdminMediaTypes(page)) ?? [];
    const media = result.slice(0, 8);
    return this.screen(
      update,
      media.length === 0
        ? '<b>📄 Носители</b>\n\nНосителей пока нет. Создайте первый через мастер.'
        : '<b>📄 Носители</b>\n\nВ заказ попадают только активные носители с опубликованной ценой, включая явно бесплатную цену 0.',
      navigationKeyboard(
        [
          ...media.map((item) => [
            {
              text: `${item.isActive ? '🟢' : '⚪'} ${item.displayName}`,
              callback_data: `admin:catalog:media:${item.id}`,
            },
          ]),
          ...this.adminPaginationRows('media', page, result.length > 8),
          [
            {
              text: '➕ Создать носитель',
              callback_data: 'admin:catalog:create:media',
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_CATALOG,
      ),
    );
  }

  private async showAdminHandwritings(
    update: ParsedBotUpdate,
    page = 0,
  ): Promise<BotResponse> {
    const result =
      (await this.catalogQuery?.listAdminHandwritingProfiles(page)) ?? [];
    const profiles = result.slice(0, 8);
    return this.screen(
      update,
      profiles.length === 0
        ? '<b>✍️ Профили почерка</b>\n\nПрофилей пока нет. Создайте готовый профиль через мастер.'
        : '<b>✍️ Профили почерка</b>\n\nКлиент видит активные готовые профили и только собственные активные индивидуальные профили с опубликованными правилами.',
      navigationKeyboard(
        [
          ...profiles.map((profile) => [
            {
              text: `${profile.status === HandwritingProfileStatus.ACTIVE ? '🟢' : '⚪'} ${profile.name}`,
              callback_data: `admin:catalog:handwriting:${profile.id}`,
            },
          ]),
          ...this.adminPaginationRows('handwriting', page, result.length > 8),
          [
            {
              text: '➕ Создать готовый профиль',
              callback_data: 'admin:catalog:create:handwriting',
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_CATALOG,
      ),
    );
  }

  private adminPaginationRows(
    section: 'tariffs' | 'tools' | 'media' | 'handwriting',
    page: number,
    hasNext: boolean,
  ): BotInlineKeyboard['inline_keyboard'] {
    if (page === 0 && !hasNext) return [];
    const prefix =
      section === 'tariffs' ? 'admin:tariffs:p' : `admin:catalog:${section}:p`;
    return [
      [
        ...(page > 0
          ? [
              {
                text: '◀️',
                callback_data: `${prefix}:${page - 1}`,
              } as BotInlineButton,
            ]
          : []),
        { text: `Страница ${page + 1}`, callback_data: `${prefix}:${page}` },
        ...(hasNext
          ? [
              {
                text: '▶️',
                callback_data: `${prefix}:${page + 1}`,
              } as BotInlineButton,
            ]
          : []),
      ],
    ];
  }

  private async showAdminCatalogCard(
    update: ParsedBotUpdate,
    kind: 'tool' | 'media' | 'handwriting',
    id: string,
  ): Promise<BotResponse> {
    const pricing = await this.catalogQuery?.getPricingRulesSnapshot();
    const draftRules = this.record(pricing?.draft?.rules);
    const publishedRules = this.record(pricing?.published?.rules);
    if (kind === 'tool') {
      const tool = await this.catalogQuery?.getAdminTool(id);
      if (tool === null || tool === undefined) throw new NotFoundException();
      return this.screen(
        update,
        [
          `<b>🖊 ${escapeHtml(tool.displayName)}</b>`,
          '',
          `Код: ${escapeHtml(tool.code)}`,
          `Тип: ${tool.type === ToolType.PEN ? 'Ручка' : 'Карандаш'}`,
          `Цвет: ${escapeHtml(tool.color)}`,
          `Вариант: ${tool.variant === null ? 'не указан' : escapeHtml(tool.variant)}`,
          `Статус: ${tool.isActive ? 'Активен' : 'Неактивен'}`,
          `Жизненный цикл: ${this.catalogLifecycle(tool.isActive, this.toolPricingSummary(publishedRules, tool.id), this.toolPricingSummary(draftRules, tool.id))}`,
          `Применение: за каждую найденную категорию текста`,
          `Опубликовано: ${this.toolPricingSummary(publishedRules, tool.id)}`,
          `В изменениях: ${this.toolPricingSummary(draftRules, tool.id)}`,
          `ID: <code>${escapeHtml(tool.id)}</code>`,
        ].join('\n'),
        navigationKeyboard(
          [
            [copyButton('📋 Скопировать ID', tool.id)],
            [
              {
                text: '✏️ Изменить данные и цену',
                callback_data: `admin:catalog:edit:tool:${tool.id}`,
              },
            ],
            [
              {
                text: tool.isActive ? '⏸ Деактивировать' : '✅ Активировать',
                callback_data: `admin:catalog:tool:${tool.isActive ? 'off' : 'on'}:${tool.id}`,
              },
            ],
          ],
          'admin:catalog:tools',
        ),
      );
    }
    if (kind === 'media') {
      const media = await this.catalogQuery?.getAdminMediaType(id);
      if (media === null || media === undefined) throw new NotFoundException();
      return this.screen(
        update,
        [
          `<b>📄 ${escapeHtml(media.displayName)}</b>`,
          '',
          `Код: ${escapeHtml(media.code)}`,
          `Тип: ${media.kind === OrderMediaType.CLIENT_NOTEBOOK ? 'носитель клиента' : media.kind === OrderMediaType.SEPARATE_SHEETS ? 'материал сервиса' : 'не задан'}`,
          `Нужна встреча: ${media.requiresMeeting ? 'да' : 'нет'}`,
          `Статус: ${media.isActive ? 'Активен' : 'Неактивен'}`,
          `Жизненный цикл: ${this.catalogLifecycle(media.isActive, this.mediaPricingSummary(publishedRules, media.id), this.mediaPricingSummary(draftRules, media.id))}`,
          `Применение: один раз за заказ`,
          `Опубликовано: ${this.mediaPricingSummary(publishedRules, media.id)}`,
          `В изменениях: ${this.mediaPricingSummary(draftRules, media.id)}`,
          `ID: <code>${escapeHtml(media.id)}</code>`,
        ].join('\n'),
        navigationKeyboard(
          [
            [copyButton('📋 Скопировать ID', media.id)],
            [
              {
                text: '✏️ Изменить данные и цену',
                callback_data: `admin:catalog:edit:media:${media.id}`,
              },
            ],
            [
              {
                text: media.isActive ? '⏸ Деактивировать' : '✅ Активировать',
                callback_data: `admin:catalog:media:${media.isActive ? 'off' : 'on'}:${media.id}`,
              },
            ],
          ],
          'admin:catalog:media',
        ),
      );
    }
    const profile = await this.catalogQuery?.getAdminHandwritingProfile(id);
    if (profile === null || profile === undefined)
      throw new NotFoundException();
    const statusRows = Object.values(HandwritingProfileStatus)
      .filter((status) => status !== profile.status)
      .map((status) => [
        {
          text:
            status === HandwritingProfileStatus.ACTIVE
              ? '✅ Активировать'
              : status === HandwritingProfileStatus.INACTIVE
                ? '⏸ Деактивировать'
                : '📝 Вернуть в черновик',
          callback_data: `admin:catalog:handwriting:${status}:${profile.id}`,
        },
      ]);
    return this.screen(
      update,
      [
        `<b>✍️ ${escapeHtml(profile.name)}</b>`,
        '',
        `Тип: ${profile.type === HandwritingProfileType.PRESET ? 'Готовый' : 'Индивидуальный'}`,
        ...(profile.systemCode === null
          ? []
          : [`Системный код: <code>${escapeHtml(profile.systemCode)}</code>`]),
        `Статус: ${profile.status === HandwritingProfileStatus.ACTIVE ? 'Доступен' : profile.status === HandwritingProfileStatus.INACTIVE ? 'Отключён' : 'Подготавливается'}`,
        ...(profile.preparation === null
          ? []
          : [
              `Этап подготовки: ${this.customHandwritingStatus(profile.preparation.status, profile.status)} (<code>${profile.preparation.status}</code>)`,
              `Шаблон отправлен: ${profile.preparation.templateSentAt === null ? 'нет' : formatBishkekDate(profile.preparation.templateSentAt)}`,
              `Подготовка оплачена: ${profile.preparation.paidAt === null ? 'нет' : formatBishkekDate(profile.preparation.paidAt)}`,
              ...(profile.preparation.paidInvoice === null
                ? []
                : [
                    `Счёт: <code>${escapeHtml(profile.preparation.paidInvoice.publicId)}</code> · заказ <code>${escapeHtml(profile.preparation.paidInvoice.order.publicId)}</code>`,
                  ]),
              `PDF клиента: ${
                profile.preparation.sourceFiles
                  .filter(
                    (file) => file.kind === HandwritingSourceKind.CLIENT_PDF,
                  )
                  .map(
                    (file) =>
                      `v${file.version} (${formatBishkekDate(file.createdAt)})`,
                  )
                  .join(', ') || 'не получен'
              }`,
              `TTF: ${profile.preparation.sourceFiles.some((file) => file.kind === HandwritingSourceKind.OPERATOR_TTF) ? 'загружен' : 'не загружен'}`,
              ...(profile.preparation.errorCode === null
                ? []
                : [
                    `Ошибка: <code>${escapeHtml(profile.preparation.errorCode)}</code>`,
                  ]),
            ]),
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: 'ℹ️ Технические детали',
              callback_data: `admin:catalog:handwriting:tech:${profile.id}`,
            },
          ],
          ...(profile.type === HandwritingProfileType.CUSTOM &&
          profile.preparation?.sourceFiles.some(
            (file) => file.kind === HandwritingSourceKind.CLIENT_PDF,
          )
            ? [
                [
                  {
                    text: '⬇️ PDF клиента',
                    callback_data: `admin:font:pdf:${profile.id}`,
                  },
                ],
                // Operator fallback only after the setup is paid.
                ...(profile.preparation?.paidAt == null
                  ? []
                  : [
                      [
                        {
                          text: '🔤 Загрузить TTF',
                          callback_data: `admin:font:ttf:${profile.id}`,
                        },
                      ],
                    ]),
              ]
            : []),
          ...(profile.type === HandwritingProfileType.CUSTOM &&
          profile.assets.length > 0
            ? [
                [
                  {
                    text: '⬇️ JSON (SFF)',
                    callback_data: `admin:font:sff:${profile.id}`,
                  },
                ],
              ]
            : []),
          ...(profile.preparation?.status ===
          HandwritingPreparationStatus.AWAITING_OPERATOR_REVIEW
            ? [
                [
                  {
                    text: '🛠 Импортировать проверенные траектории',
                    callback_data: `admin:font:asset:${profile.id}`,
                  },
                ],
              ]
            : []),
          ...statusRows,
        ],
        'admin:catalog:handwriting',
      ),
    );
  }

  private toolPricingSummary(
    rules: Record<string, unknown> | null,
    toolId: string,
  ): string {
    const values = this.record(rules?.toolChargesByToolAndCategory);
    if (values === null) return 'не настроено';
    const configured = SUPPORTED_TOOL_PRICING_CATEGORIES.flatMap((category) => {
      const value = values[`${toolId}:${category}`];
      return typeof value === 'string'
        ? [`${TOOL_CATEGORY_LABELS[category]} — ${surchargeLabel(value)}`]
        : [];
    });
    return configured.length === 0 ? 'не настроено' : configured.join('; ');
  }

  private mediaPricingSummary(
    rules: Record<string, unknown> | null,
    mediaId: string,
  ): string {
    const value = this.record(rules?.mediaPrices)?.[mediaId];
    return typeof value === 'string' ? surchargeLabel(value) : 'не настроено';
  }

  private catalogLifecycle(
    active: boolean,
    published: string,
    draft: string,
  ): string {
    if (!active) return 'Неактивно — скрыто от клиентов';
    if (published !== 'не настроено') return 'Опубликовано — доступно клиентам';
    if (draft !== 'не настроено') {
      return 'Сохранено в черновик — клиенты ещё не видят';
    }
    return 'Не сохранено';
  }

  private async showHandwritingTechnicalDetails(
    update: ParsedBotUpdate,
    profileId: string,
  ): Promise<BotResponse> {
    const profile =
      await this.catalogQuery?.getAdminHandwritingProfile(profileId);
    if (profile === null || profile === undefined)
      throw new NotFoundException();
    const asset = await this.prisma.handwritingAsset.findFirst({
      where: { profileId, status: 'ACTIVE' },
      orderBy: { version: 'desc' },
    });
    return this.screen(
      update,
      [
        '<b>ℹ️ Технические детали шрифта</b>',
        '',
        `Profile ID: <code>${escapeHtml(profile.id)}</code>`,
        `Формат asset: <code>${profile.formatVersion}</code>`,
        `Asset ID: ${asset === null ? 'нет' : `<code>${escapeHtml(asset.id)}</code>`}`,
        `Checksum: ${asset === null ? 'нет' : `<code>${escapeHtml(asset.sha256)}</code>`}`,
        '',
        '<i>Версия определяется сервером и не редактируется вручную.</i>',
      ].join('\n'),
      navigationKeyboard(
        [
          [copyButton('📋 Скопировать Profile ID', profile.id)],
          ...(asset === null
            ? []
            : [[copyButton('📋 Скопировать checksum', asset.sha256)]]),
        ],
        `admin:catalog:handwriting:${profile.id}`,
      ),
    );
  }

  private async startCatalogCreate(
    update: ParsedBotUpdate,
    user: User,
    kind: 'tool' | 'media' | 'handwriting',
  ): Promise<BotResponse> {
    const step =
      kind === 'tool'
        ? 'catalogToolCode'
        : kind === 'media'
          ? 'catalogMediaCode'
          : 'catalogHandwritingName';
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
      step,
      operationId: `tg:${update.updateId.toString()}:catalog:${kind}`,
    });
    const text =
      kind === 'handwriting'
        ? '<b>Новый готовый профиль почерка</b>\n\nВведите понятное клиенту название.'
        : `<b>${kind === 'tool' ? 'Новый инструмент' : 'Новый носитель'} · код</b>\n\nВведите стабильный код латиницей в верхнем регистре, например <code>${kind === 'tool' ? 'BLUE_PEN' : 'SEPARATE_SHEETS'}</code>.`;
    return this.screen(
      update,
      text,
      navigationKeyboard(
        [],
        kind === 'tool'
          ? 'admin:catalog:tools'
          : kind === 'media'
            ? 'admin:catalog:media'
            : 'admin:catalog:handwriting',
      ),
    );
  }

  private async startCatalogEdit(
    update: ParsedBotUpdate,
    user: User,
    kind: 'tool' | 'media',
    id: string,
  ): Promise<BotResponse> {
    const snapshot = await this.catalogQuery?.getPricingRulesSnapshot();
    const rules = this.record(snapshot?.published?.rules);
    if (kind === 'tool') {
      const tool = await this.catalogQuery?.getAdminTool(id);
      const charges = this.record(rules?.toolChargesByToolAndCategory);
      if (tool === null || tool === undefined || charges === null) {
        throw new NotFoundException();
      }
      const currentCharges = Object.fromEntries(
        SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) => [
          category,
          charges[`${tool.id}:${category}`],
        ]),
      );
      if (
        Object.values(currentCharges).some((value) => typeof value !== 'string')
      ) {
        return this.acknowledge(
          update,
          'Сначала восстановите опубликованные цены.',
        );
      }
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        mode: 'edit',
        step: 'catalogToolName',
        itemId: tool.id,
        operationId: `tg:${update.updateId.toString()}:catalog:edit:tool:${tool.id}`,
        code: tool.code,
        displayName: tool.displayName,
        type: tool.type,
        color: tool.color,
        variant: tool.variant,
        charges: currentCharges,
      });
      return this.screen(
        update,
        `<b>Изменить инструмент · название</b>\n\nКод <code>${escapeHtml(tool.code)}</code> не изменяется.\nТекущее название: <b>${escapeHtml(tool.displayName)}</b>\n\nВведите новое название или оставьте текущее.`,
        navigationKeyboard(
          [
            [
              {
                text: 'Оставить без изменений',
                callback_data: 'admin:catalog:edit:keep:tool:name',
              },
            ],
          ],
          `admin:catalog:tool:${tool.id}`,
        ),
      );
    }

    const media = await this.catalogQuery?.getAdminMediaType(id);
    const prices = this.record(rules?.mediaPrices);
    const priceKgs = prices?.[id];
    if (
      media === null ||
      media === undefined ||
      media.kind === null ||
      typeof priceKgs !== 'string'
    ) {
      throw new NotFoundException();
    }
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
      mode: 'edit',
      step: 'catalogMediaName',
      itemId: media.id,
      operationId: `tg:${update.updateId.toString()}:catalog:edit:media:${media.id}`,
      code: media.code,
      displayName: media.displayName,
      kind: media.kind,
      requiresMeeting: media.requiresMeeting,
      priceKgs,
    });
    return this.screen(
      update,
      `<b>Изменить носитель · название</b>\n\nКод <code>${escapeHtml(media.code)}</code> не изменяется.\nТекущее название: <b>${escapeHtml(media.displayName)}</b>\n\nВведите новое название или оставьте текущее.`,
      navigationKeyboard(
        [
          [
            {
              text: 'Оставить без изменений',
              callback_data: 'admin:catalog:edit:keep:media:name',
            },
          ],
        ],
        `admin:catalog:media:${media.id}`,
      ),
    );
  }

  private async keepCatalogEditValue(
    update: ParsedBotUpdate,
    user: User,
    kind: 'tool' | 'media',
    field: 'name' | 'type' | 'color' | 'kind' | 'price',
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
      flow?.mode !== 'edit' ||
      typeof flow.itemId !== 'string'
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    if (
      kind === 'tool' &&
      field === 'name' &&
      flow.step === 'catalogToolName'
    ) {
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: 'catalogToolType',
      });
      return this.screen(
        update,
        `<b>Изменить инструмент · тип</b>\n\nТекущее значение: ${flow.type === ToolType.PEN ? 'Ручка' : 'Карандаш'}.`,
        navigationKeyboard(
          [
            [
              {
                text: 'Оставить без изменений',
                callback_data: 'admin:catalog:edit:keep:tool:type',
              },
            ],
            [
              {
                text: '🖊 Ручка',
                callback_data: 'admin:catalog:create:tool:type:PEN',
              },
              {
                text: '✏️ Карандаш',
                callback_data: 'admin:catalog:create:tool:type:PENCIL',
              },
            ],
          ],
          `admin:catalog:tool:${flow.itemId}`,
        ),
      );
    }
    if (
      kind === 'tool' &&
      field === 'type' &&
      flow.step === 'catalogToolType'
    ) {
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: 'catalogToolColor',
      });
      return this.screen(
        update,
        `<b>Изменить инструмент · цвет</b>\n\nТекущее значение: ${escapeHtml(String(flow.color))}.\n\nВведите новое значение или оставьте текущее.`,
        navigationKeyboard(
          [
            [
              {
                text: 'Оставить без изменений',
                callback_data: 'admin:catalog:edit:keep:tool:color',
              },
            ],
          ],
          `admin:catalog:tool:${flow.itemId}`,
        ),
      );
    }
    if (
      kind === 'tool' &&
      field === 'color' &&
      flow.step === 'catalogToolColor'
    ) {
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: 'catalogToolPricingMode',
      });
      return this.screen(
        update,
        '<b>Изменить инструмент · цена</b>\n\nМожно сохранить текущие пять цен или задать новые.',
        navigationKeyboard(
          [
            [
              {
                text: 'Оставить без изменений',
                callback_data: 'admin:catalog:edit:keep:tool:price',
              },
            ],
            [
              {
                text: 'Одинаковая для всех',
                callback_data: 'admin:catalog:create:tool:price:same',
              },
            ],
            [
              {
                text: 'Настроить отдельно',
                callback_data: 'admin:catalog:create:tool:price:separate',
              },
            ],
            [
              {
                text: 'Без доплаты',
                callback_data: 'admin:catalog:create:tool:price:free',
              },
            ],
          ],
          `admin:catalog:tool:${flow.itemId}`,
        ),
      );
    }
    if (
      kind === 'tool' &&
      field === 'price' &&
      flow.step === 'catalogToolPricingMode'
    ) {
      const next = { ...flow, step: 'catalogToolPreview' };
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_PRICING_INPUT,
        next,
      );
      return this.showCatalogCreatePreview(update, user, 'tool', next);
    }
    if (
      kind === 'media' &&
      field === 'name' &&
      flow.step === 'catalogMediaName'
    ) {
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: 'catalogMediaKind',
      });
      return this.screen(
        update,
        `<b>Изменить носитель · тип</b>\n\nТекущее значение: ${flow.kind === OrderMediaType.CLIENT_NOTEBOOK ? 'носитель клиента' : 'материал сервиса'}.`,
        navigationKeyboard(
          [
            [
              {
                text: 'Оставить без изменений',
                callback_data: 'admin:catalog:edit:keep:media:kind',
              },
            ],
            [
              {
                text: '📄 Материал сервиса',
                callback_data:
                  'admin:catalog:create:media:kind:SEPARATE_SHEETS',
              },
            ],
            [
              {
                text: '📓 Носитель клиента',
                callback_data:
                  'admin:catalog:create:media:kind:CLIENT_NOTEBOOK',
              },
            ],
          ],
          `admin:catalog:media:${flow.itemId}`,
        ),
      );
    }
    if (
      kind === 'media' &&
      field === 'kind' &&
      flow.step === 'catalogMediaKind'
    ) {
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: 'catalogMediaPrice',
      });
      return this.screen(
        update,
        `<b>Изменить носитель · цена</b>\n\nТекущее значение: ${surchargeLabel(String(flow.priceKgs))}.\n\nВведите новую цену или оставьте текущую.`,
        navigationKeyboard(
          [
            [
              {
                text: 'Оставить без изменений',
                callback_data: 'admin:catalog:edit:keep:media:price',
              },
            ],
          ],
          `admin:catalog:media:${flow.itemId}`,
        ),
      );
    }
    if (
      kind === 'media' &&
      field === 'price' &&
      flow.step === 'catalogMediaPrice'
    ) {
      const next = { ...flow, step: 'catalogMediaPreview' };
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_PRICING_INPUT,
        next,
      );
      return this.showCatalogCreatePreview(update, user, 'media', next);
    }
    return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
  }

  private async showCatalogCreatePreview(
    update: ParsedBotUpdate,
    user: User,
    kind: 'tool' | 'media',
    flow: Record<string, unknown>,
  ): Promise<BotResponse> {
    const displayName =
      typeof flow.displayName === 'string' ? flow.displayName : '';
    if (kind === 'tool') {
      const charges = this.record(flow.charges);
      if (
        typeof flow.code !== 'string' ||
        displayName.length === 0 ||
        (flow.type !== ToolType.PEN && flow.type !== ToolType.PENCIL) ||
        typeof flow.color !== 'string' ||
        charges === null ||
        !SUPPORTED_TOOL_PRICING_CATEGORIES.every(
          (category) => typeof charges[category] === 'string',
        )
      ) {
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
      }
      await this.auditCatalogPricePreview(user, kind, flow);
      const editing = flow.mode === 'edit';
      return this.screen(
        update,
        [
          `<b>🖊 ${editing ? 'Изменение инструмента' : 'Новый инструмент'}</b>`,
          '',
          `Название: ${escapeHtml(displayName)}`,
          `Тип: ${flow.type === ToolType.PEN ? 'Ручка' : 'Карандаш'}`,
          `Цвет: ${escapeHtml(flow.color)}`,
          'Начисление: отдельно за каждую найденную категорию текста',
          ...SUPPORTED_TOOL_PRICING_CATEGORIES.map(
            (category) =>
              `${TOOL_CATEGORY_LABELS[category]}: ${surchargeLabel(String(charges[category]))}`,
          ),
          '',
          'Статус: Не сохранено.',
          'После подтверждения инструмент будет создан, активирован и опубликован одной операцией. Клиенты сразу увидят его.',
        ].join('\n'),
        navigationKeyboard(
          [
            [
              {
                text: editing
                  ? '✅ Сохранить и опубликовать'
                  : '✅ Создать, активировать и опубликовать',
                callback_data: 'admin:catalog:create:confirm:tool',
              },
            ],
            [
              {
                text: '✏️ Изменить данные',
                callback_data:
                  editing && typeof flow.itemId === 'string'
                    ? `admin:catalog:edit:tool:${flow.itemId}`
                    : 'admin:catalog:create:tool',
              },
            ],
          ],
          'admin:catalog:tools',
        ),
      );
    }
    if (
      typeof flow.code !== 'string' ||
      displayName.length === 0 ||
      (flow.kind !== OrderMediaType.SEPARATE_SHEETS &&
        flow.kind !== OrderMediaType.CLIENT_NOTEBOOK) ||
      typeof flow.priceKgs !== 'string'
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.auditCatalogPricePreview(user, kind, flow);
    const editing = flow.mode === 'edit';
    return this.screen(
      update,
      [
        `<b>📓 ${editing ? 'Изменение: ' : ''}${escapeHtml(displayName)}</b>`,
        '',
        `Требуется встреча: ${flow.requiresMeeting ? 'Да' : 'Нет'}`,
        `Тип: ${flow.kind === OrderMediaType.CLIENT_NOTEBOOK ? 'носитель клиента' : 'материал сервиса'}`,
        `Доплата: ${surchargeLabel(flow.priceKgs)} один раз за заказ`,
        '',
        'Статус: Не сохранено.',
        'После подтверждения носитель будет создан, активирован и опубликован одной операцией. Клиенты сразу увидят его.',
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: editing
                ? '✅ Сохранить и опубликовать'
                : '✅ Создать, активировать и опубликовать',
              callback_data: 'admin:catalog:create:confirm:media',
            },
          ],
          [
            {
              text: '✏️ Изменить данные',
              callback_data:
                editing && typeof flow.itemId === 'string'
                  ? `admin:catalog:edit:media:${flow.itemId}`
                  : 'admin:catalog:create:media',
            },
          ],
        ],
        'admin:catalog:media',
      ),
    );
  }

  private async auditCatalogPricePreview(
    user: User,
    kind: 'tool' | 'media',
    flow: Record<string, unknown>,
  ): Promise<void> {
    const operationId =
      typeof flow.operationId === 'string' ? flow.operationId : 'unknown';
    await this.prisma.adminAuditEvent.create({
      data: {
        actorUserId: user.id,
        action: 'CATALOG_PRICE_PREVIEWED',
        entityType: kind === 'tool' ? 'Tool' : 'MediaType',
        entityId: operationId,
        metadata: {
          operationId,
          code: typeof flow.code === 'string' ? flow.code : '',
          pricingKey:
            kind === 'tool' ? 'toolChargesByToolAndCategory' : 'mediaPrices',
          values:
            kind === 'tool'
              ? (flow.charges ?? {})
              : { fixedPerOrderKgs: flow.priceKgs ?? '' },
        },
      },
    });
  }

  private async completeCatalogCreation(
    update: ParsedBotUpdate,
    user: User,
    kind: 'tool' | 'media',
    target: 'PUBLISH' | 'DRAFT' = 'PUBLISH',
  ): Promise<BotResponse> {
    if (this.catalogPricingAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
      flow === null ||
      flow.step !== `catalog${kind === 'tool' ? 'Tool' : 'Media'}Preview` ||
      typeof flow.code !== 'string' ||
      typeof flow.displayName !== 'string' ||
      typeof flow.operationId !== 'string'
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    if (target === 'PUBLISH') {
      const pendingDraft = await this.pendingPricingDraft();
      if (pendingDraft !== null) {
        return this.showCatalogCreationDraftChoice(update, kind, pendingDraft);
      }
    }
    const result =
      kind === 'tool'
        ? await this.catalogPricingAdmin.createTool(user, {
            target,
            code: flow.code,
            displayName: flow.displayName,
            type: flow.type as ToolType,
            color: String(flow.color),
            ...(typeof flow.variant === 'string'
              ? { variant: flow.variant }
              : {}),
            operationId: flow.operationId,
            ...(typeof flow.itemId === 'string' ? { itemId: flow.itemId } : {}),
            charges: Object.fromEntries(
              SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) => [
                category,
                String(this.record(flow.charges)?.[category]),
              ]),
            ) as Record<
              (typeof SUPPORTED_TOOL_PRICING_CATEGORIES)[number],
              string
            >,
          })
        : await this.catalogPricingAdmin.createMedia(user, {
            target,
            code: flow.code,
            displayName: flow.displayName,
            kind: flow.kind as OrderMediaType,
            requiresMeeting: Boolean(flow.requiresMeeting),
            priceKgs: String(flow.priceKgs),
            operationId: flow.operationId,
            ...(typeof flow.itemId === 'string' ? { itemId: flow.itemId } : {}),
          });
    if (result.state === 'CONFLICTING_CODE') {
      await this.clearFlow(user.id);
      return this.screen(
        update,
        '<b>⚠️ Код уже занят</b>\n\nСущность с таким кодом существует, но её данные отличаются. Выберите другой стабильный код.',
        navigationKeyboard(
          [
            ...(result.item === null
              ? []
              : [
                  [
                    {
                      text: '👁 Открыть существующую карточку',
                      callback_data: `admin:catalog:${kind}:${result.item.id}`,
                    },
                  ],
                ]),
            [
              {
                text: '➕ Начать заново',
                callback_data: `admin:catalog:create:${kind}`,
              },
            ],
          ],
          `admin:catalog:${kind === 'tool' ? 'tools' : 'media'}`,
        ),
      );
    }
    await this.clearFlow(user.id);
    const itemId = result.item?.id;
    if (target === 'DRAFT') {
      return this.screen(
        update,
        [
          '<b>🟡 Сохранено в черновик — клиенты ещё не видят</b>',
          '',
          `Цена позиции добавлена в черновик прайса v${result.publishedVersion}.`,
          'Клиенты увидят позицию только после публикации всего черновика. Перед публикацией будет показан общий diff.',
        ].join('\n'),
        navigationKeyboard(
          [
            [
              {
                text: '📝 Открыть черновик',
                callback_data: BOT_CALLBACKS.ADMIN_PRICING_DRAFT,
              },
            ],
            ...(itemId === undefined
              ? []
              : [
                  [
                    {
                      text: '👁 Открыть карточку',
                      callback_data: `admin:catalog:${kind}:${itemId}`,
                    },
                  ],
                ]),
          ],
          `admin:catalog:${kind === 'tool' ? 'tools' : 'media'}`,
        ),
      );
    }
    return this.screen(
      update,
      [
        `<b>✅ ${result.state === 'ALREADY_CREATED_WITH_SAME_RULE' ? 'Уже опубликовано' : flow.mode === 'edit' ? 'Изменения опубликованы' : 'Создано и опубликовано'}</b>`,
        '',
        'Статус: Опубликовано — доступно клиентам.',
        `Позиция активна в опубликованном прайсе v${result.publishedVersion}.`,
      ].join('\n'),
      navigationKeyboard(
        [
          ...(itemId === undefined
            ? []
            : [
                [
                  {
                    text: '👁 Открыть карточку',
                    callback_data: `admin:catalog:${kind}:${itemId}`,
                  },
                ],
              ]),
        ],
        `admin:catalog:${kind === 'tool' ? 'tools' : 'media'}`,
      ),
    );
  }

  private async pendingPricingDraft(): Promise<{
    version: number;
    changes: string[];
  } | null> {
    const draft = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.DRAFT },
      orderBy: { version: 'desc' },
      select: { version: true, rules: true },
    });
    if (draft === null) return null;
    const published = await this.prisma.pricingConfigurationVersion.findFirst({
      where: { status: PricingConfigurationStatus.PUBLISHED },
      orderBy: { version: 'desc' },
      select: { rules: true },
    });
    return {
      version: draft.version,
      changes: pricingRuleChangeSummary(published?.rules ?? null, draft.rules),
    };
  }

  private showCatalogCreationDraftChoice(
    update: ParsedBotUpdate,
    kind: 'tool' | 'media',
    draft: { version: number; changes: string[] },
  ): BotResponse {
    return this.screen(
      update,
      [
        '<b>📝 Уже есть неопубликованный черновик прайса</b>',
        '',
        `Черновик v${draft.version} ждёт публикации. Чтобы не опубликовать чужие изменения незаметно, позиция пока не создана.`,
        '',
        '<b>Изменения в черновике</b>',
        ...(draft.changes.length === 0
          ? ['• отличий от опубликованного прайса нет']
          : draft.changes.map((line) => `• ${escapeHtml(line)}`)),
        '',
        'Статус позиции: Не сохранено.',
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '📝 Продолжить текущий черновик',
              callback_data: BOT_CALLBACKS.ADMIN_PRICING_DRAFT,
            },
          ],
          [
            {
              text: '➕ Добавить позицию в текущий черновик',
              callback_data: `admin:catalog:create:confirm:${kind}:draft`,
            },
          ],
          [
            {
              text: '✖️ Отменить создание',
              callback_data: `admin:catalog:create:cancel:${kind}`,
            },
          ],
        ],
        `admin:catalog:${kind === 'tool' ? 'tools' : 'media'}`,
      ),
    );
  }

  private async handleCatalogCreateText(
    update: ParsedBotUpdate,
    user: User,
    flow: Record<string, unknown>,
    text: string,
  ): Promise<BotResponse | null> {
    if (flow.step === 'catalogToolCode' || flow.step === 'catalogMediaCode') {
      if (!/^[A-Z][A-Z0-9_]{1,63}$/u.test(text)) {
        return this.screen(
          update,
          '<b>⚠️ Некорректный код</b>\n\nИспользуйте 2–64 символа: A–Z, цифры и подчёркивание; первый символ — буква.',
          navigationKeyboard([], BOT_CALLBACKS.ADMIN_CATALOG),
        );
      }
      const canonicalCodes = new Set<string>([
        ...CATALOG_BOOTSTRAP_MANIFEST.tools.map(({ code }) => code),
        ...CATALOG_BOOTSTRAP_MANIFEST.media.map(({ code }) => code),
      ]);
      if (canonicalCodes.has(text) && this.catalogBootstrap !== undefined) {
        const release = await this.catalogBootstrap.preview();
        if (release.state !== 'HEALTHY') {
          await this.clearFlow(user.id);
          return this.showCatalogReleasePreview(update, user);
        }
      }
      const tool = flow.step === 'catalogToolCode';
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: tool ? 'catalogToolName' : 'catalogMediaName',
        code: text,
      });
      return this.screen(
        update,
        `<b>${tool ? 'Новый инструмент' : 'Новый носитель'} · название</b>\n\nВведите понятное клиенту название.`,
        navigationKeyboard(
          [],
          tool ? 'admin:catalog:tools' : 'admin:catalog:media',
        ),
      );
    }
    if (flow.step === 'catalogToolName' || flow.step === 'catalogMediaName') {
      if ([...text].length < 1 || [...text].length > 100) {
        return this.screen(
          update,
          '<b>⚠️ Некорректное название</b>\n\nВведите от 1 до 100 символов.',
          navigationKeyboard([], BOT_CALLBACKS.ADMIN_CATALOG),
        );
      }
      const tool = flow.step === 'catalogToolName';
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: tool ? 'catalogToolType' : 'catalogMediaKind',
        displayName: text,
      });
      return this.screen(
        update,
        tool
          ? '<b>Новый инструмент · тип</b>\n\nВыберите физический тип.'
          : '<b>Новый носитель · тип</b>\n\nВыберите операционный тип. Название и технический code не влияют на процесс заказа.',
        navigationKeyboard(
          tool
            ? [
                ...(flow.mode === 'edit'
                  ? [
                      [
                        {
                          text: 'Оставить без изменений',
                          callback_data: 'admin:catalog:edit:keep:tool:type',
                        },
                      ],
                    ]
                  : []),
                [
                  {
                    text: '🖊 Ручка',
                    callback_data: 'admin:catalog:create:tool:type:PEN',
                  },
                  {
                    text: '✏️ Карандаш',
                    callback_data: 'admin:catalog:create:tool:type:PENCIL',
                  },
                ],
              ]
            : [
                ...(flow.mode === 'edit'
                  ? [
                      [
                        {
                          text: 'Оставить без изменений',
                          callback_data: 'admin:catalog:edit:keep:media:kind',
                        },
                      ],
                    ]
                  : []),
                [
                  {
                    text: '📄 Материал сервиса',
                    callback_data:
                      'admin:catalog:create:media:kind:SEPARATE_SHEETS',
                  },
                ],
                [
                  {
                    text: '📓 Носитель клиента',
                    callback_data:
                      'admin:catalog:create:media:kind:CLIENT_NOTEBOOK',
                  },
                ],
              ],
          tool ? 'admin:catalog:tools' : 'admin:catalog:media',
        ),
      );
    }
    if (flow.step === 'catalogToolColor') {
      if (
        typeof flow.code !== 'string' ||
        typeof flow.displayName !== 'string' ||
        (flow.type !== ToolType.PEN && flow.type !== ToolType.PENCIL) ||
        this.catalogAdmin === undefined
      ) {
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
      }
      if ([...text].length < 1 || [...text].length > 64) {
        return this.screen(
          update,
          '<b>⚠️ Некорректный цвет</b>\n\nВведите от 1 до 64 символов.',
          navigationKeyboard([], 'admin:catalog:tools'),
        );
      }
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: 'catalogToolPricingMode',
        color: text,
      });
      return this.screen(
        update,
        `<b>${flow.mode === 'edit' ? 'Изменить инструмент' : 'Новый инструмент'} · начисление</b>\n\nТекущая версия прайса поддерживает доплату за каждую реально найденную категорию текста. Можно задать одну сумму для всех категорий, настроить их отдельно или явно сохранить нулевую доплату.`,
        navigationKeyboard(
          [
            ...(flow.mode === 'edit'
              ? [
                  [
                    {
                      text: 'Оставить без изменений',
                      callback_data: 'admin:catalog:edit:keep:tool:price',
                    },
                  ],
                ]
              : []),
            [
              {
                text: 'Одинаковая для всех категорий',
                callback_data: 'admin:catalog:create:tool:price:same',
              },
            ],
            [
              {
                text: 'Настроить отдельно',
                callback_data: 'admin:catalog:create:tool:price:separate',
              },
            ],
            [
              {
                text: 'Без доплаты',
                callback_data: 'admin:catalog:create:tool:price:free',
              },
            ],
          ],
          'admin:catalog:tools',
        ),
      );
    }
    if (
      flow.step === 'catalogToolPriceAll' ||
      flow.step === 'catalogToolPriceSeparate' ||
      flow.step === 'catalogMediaPrice'
    ) {
      const priceKgs = normalizeSurcharge(text);
      if (priceKgs === null) {
        return this.screen(
          update,
          '<b>⚠️ Некорректная доплата</b>\n\nВведите сумму от 0 до 1 000 000 сом, максимум с двумя знаками после точки или запятой. Отрицательные значения и степень не поддерживаются.',
          navigationKeyboard(
            [],
            flow.step === 'catalogMediaPrice'
              ? 'admin:catalog:media'
              : 'admin:catalog:tools',
          ),
        );
      }
      if (flow.step === 'catalogMediaPrice') {
        const next = {
          ...flow,
          step: 'catalogMediaPreview',
          priceKgs,
        };
        await this.setAdminFlow(
          user.id,
          BotSessionState.ADMIN_PRICING_INPUT,
          next,
        );
        return this.showCatalogCreatePreview(update, user, 'media', next);
      }
      if (flow.step === 'catalogToolPriceAll') {
        const next = {
          ...flow,
          step: 'catalogToolPreview',
          charges: Object.fromEntries(
            SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) => [
              category,
              priceKgs,
            ]),
          ),
        };
        await this.setAdminFlow(
          user.id,
          BotSessionState.ADMIN_PRICING_INPUT,
          next,
        );
        return this.showCatalogCreatePreview(update, user, 'tool', next);
      }
      const index =
        typeof flow.categoryIndex === 'number' ? flow.categoryIndex : 0;
      const category = SUPPORTED_TOOL_PRICING_CATEGORIES[index];
      if (category === undefined) {
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
      }
      const charges = {
        ...(this.record(flow.charges) ?? {}),
        [category]: priceKgs,
      };
      const nextCategory = SUPPORTED_TOOL_PRICING_CATEGORIES[index + 1];
      const next = {
        ...flow,
        step:
          nextCategory === undefined
            ? 'catalogToolPreview'
            : 'catalogToolPriceSeparate',
        categoryIndex: index + 1,
        charges,
      };
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_PRICING_INPUT,
        next,
      );
      return nextCategory === undefined
        ? this.showCatalogCreatePreview(update, user, 'tool', next)
        : this.screen(
            update,
            `<b>💰 ${TOOL_CATEGORY_LABELS[nextCategory]}</b>\n\nВведите доплату за эту категорию. 0 означает «Без доплаты».`,
            navigationKeyboard([], 'admin:catalog:tools'),
          );
    }
    if (flow.step === 'catalogHandwritingName') {
      if ([...text].length < 1 || [...text].length > 100) {
        return this.screen(
          update,
          '<b>⚠️ Некорректное название</b>\n\nВведите от 1 до 100 символов.',
          navigationKeyboard([], 'admin:catalog:handwriting'),
        );
      }
      if (this.catalogAdmin === undefined) {
        return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
      }
      const profile = await this.catalogAdmin.createPresetHandwriting(
        user,
        text,
      );
      await this.clearFlow(user.id);
      return this.showAdminCatalogCard(update, 'handwriting', profile.id);
    }
    return null;
  }

  private async showAdminTariffs(
    update: ParsedBotUpdate,
    page = 0,
  ): Promise<BotResponse> {
    const result = (await this.catalogQuery?.listAdminTariffs(page)) ?? [];
    const tariffs = result.slice(0, 8);
    const rows = tariffs.map((tariff) => {
      const version = tariff.versions[0];
      return [
        {
          text: `${tariff.isActive ? '🟢' : '⚪'} ${tariff.code}${version === undefined ? '' : ` · v${version.version}`}`,
          callback_data: `admin:tariff:view:${tariff.id}`,
        },
      ];
    });
    return this.screen(
      update,
      tariffs.length === 0
        ? '<b>💳 Тарифы каталога</b>\n\nТарифов пока нет. Создайте первую версию через мастер.'
        : '<b>💳 Тарифы каталога</b>\n\n🟢 активен · ⚪ неактивен. Откройте карточку для просмотра двух разных ID и допустимых действий.',
      navigationKeyboard(
        [
          ...rows,
          ...this.adminPaginationRows('tariffs', page, result.length > 8),
          [
            {
              text: '➕ Создать версию тарифа',
              callback_data: BOT_CALLBACKS.ADMIN_TARIFF_CREATE,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_PRICING,
      ),
    );
  }

  private async showAdminTariffCard(
    update: ParsedBotUpdate,
    tariffId: string,
  ): Promise<BotResponse> {
    const projection =
      typeof this.catalogQuery?.getTariffVersionAvailability === 'function'
        ? await this.catalogQuery.getTariffVersionAvailability(tariffId)
        : null;
    const tariff =
      projection?.tariff ?? (await this.catalogQuery?.getAdminTariff(tariffId));
    if (tariff === null || tariff === undefined) {
      throw new NotFoundException('Tariff not found');
    }
    const version = tariff.versions[0];
    const configs =
      version === undefined
        ? []
        : await this.prisma.pricingConfigurationVersion.findMany({
            where: { status: { in: ['DRAFT', 'PUBLISHED'] } },
            select: { status: true, rules: true },
          });
    const pricingStatuses = configs
      .filter((config) => this.pricingContains(config.rules, version?.id ?? ''))
      .map((config) =>
        config.status === 'PUBLISHED' ? 'опубликован' : 'черновик',
      );
    const availability = projection?.availability ?? null;
    const text = [
      `<b>💳 ${version === undefined ? tariff.code : escapeHtml(version.displayName)}</b>`,
      '',
      `Код: ${tariff.code}`,
      `Статус тарифа: ${tariff.isActive ? 'Активен' : 'Неактивен'}`,
      `ID тарифа: <code>${escapeHtml(tariff.id)}</code>`,
      ...(version === undefined
        ? ['Текущей версии нет.']
        : [
            `Версия: ${version.version}`,
            `Цена: ${formatKgs(version.pricePerPageKgs)}/страница`,
            `Действует с: ${formatBishkekDate(version.validFrom)}`,
            `Действует до: ${version.validTo === null ? 'без указанной даты' : formatBishkekDate(version.validTo)}`,
            `ID версии: <code>${escapeHtml(version.id)}</code>`,
            `В прайсе: ${availability === null ? (pricingStatuses.length === 0 ? 'Нет' : pricingStatuses.join(', ')) : availability.inPublishedPricing ? 'Опубликован' : availability.inDraftPricing ? 'Только в черновике' : 'Нет'}`,
            '',
            '<b>Доступность клиенту</b>',
            `Сам тариф активен: ${tariff.isActive ? 'да' : 'нет'}`,
            `Версия действует сейчас: ${availability?.effectiveNow === true ? 'да' : version.validFrom > new Date() ? `нет, начнёт ${formatBishkekDate(version.validFrom)}` : 'нет'}`,
            `Добавлена в черновик прайса: ${availability?.inDraftPricing === true ? 'да' : 'нет'}`,
            `В опубликованном прайсе: ${availability?.inPublishedPricing === true ? 'да' : 'нет'}`,
            `Доступна клиенту сейчас: ${availability?.availableToClient === true ? 'да' : 'нет'}`,
            ...(availability?.unavailableReason === null ||
            availability === null
              ? []
              : [`Причина: ${escapeHtml(availability.unavailableReason)}`]),
          ]),
    ].join('\n');
    const rows = [
      [copyButton('📋 Скопировать ID тарифа', tariff.id)],
      ...(version === undefined
        ? []
        : [
            [copyButton('📋 Скопировать ID версии', version.id)],
            [
              {
                text: '➕ Добавить версию в черновик прайса',
                callback_data: `admin:pricing:add:${version.id}`,
              },
            ],
          ]),
      [
        {
          text: tariff.isActive
            ? '⏸ Деактивировать тариф'
            : '✅ Активировать тариф',
          callback_data: `admin:tariff:${tariff.isActive ? 'off' : 'on'}:${tariff.id}`,
        },
      ],
      [
        {
          text: '✏️ Изменить тариф',
          callback_data: `admin:tariff:edit:${tariff.id}`,
        },
      ],
      ...(version === undefined
        ? []
        : [
            [
              {
                text: '📅 Сменить дату начала',
                callback_data: `admin:tariff:date:${version.id}`,
              },
            ],
          ]),
      [
        {
          text: '➕ Создать новую версию',
          callback_data: `admin:tariff:version:${tariff.code}`,
        },
      ],
    ];
    return this.screen(
      update,
      text,
      navigationKeyboard(rows, BOT_CALLBACKS.ADMIN_TARIFFS),
    );
  }

  private async showPricingDraft(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.pricingConfiguration === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const draft = await this.pricingConfiguration.createDraft(user);
    const rules = this.record(draft.rules);
    const prices = this.record(rules?.tariffPricesByVersion);
    const configuredVersions =
      typeof this.catalogQuery?.getTariffVersionsByIds === 'function'
        ? await this.catalogQuery.getTariffVersionsByIds(
            Object.keys(prices ?? {}),
          )
        : [];
    const hasValidity = Number.isSafeInteger(rules?.quoteValidityMinutes);
    const roundingPolicy = this.record(rules?.roundingPolicy);
    const ruleCount = (name: string) =>
      Object.keys(this.record(rules?.[name]) ?? {}).length;
    const text = [
      '<b>💳 Неопубликованные изменения прайса</b>',
      '',
      `Будущая редакция: №${draft.version}`,
      `Версий тарифов: ${Object.keys(prices ?? {}).length}`,
      `Срок действия расчёта: ${hasValidity ? `${String(rules?.quoteValidityMinutes)} мин.` : 'не настроен'}`,
      `Округление: ${roundingPolicy === null ? 'не настроено' : `${String(roundingPolicy.mode)} · ${String(roundingPolicy.scale)}`}`,
      `Тарифные доплаты за графику: ${ruleCount('drawingPricePerExtraByTariffVersion')}`,
      `Правила инструментов: ${ruleCount('toolChargesByToolAndCategory')}`,
      `Правила носителей: ${ruleCount('mediaPrices')}`,
      `Коэффициенты почерка: ${ruleCount('handwritingCoefficients')}`,
      `Подготовка почерка: ${ruleCount('customHandwritingSetupPrices')}`,
      `Срочность: ${this.record(rules?.urgencyCoefficients)?.EXPRESS === undefined ? 'Express не настроен' : `Standard ×1; Express ×${String(this.record(rules?.urgencyCoefficients)?.EXPRESS)}`}`,
      '',
      '<i>Эти изменения не влияют на клиентские расчёты до публикации.</i>',
    ].join('\n');
    return this.screen(
      update,
      text,
      navigationKeyboard(
        [
          [
            {
              text: '➕ Добавить версию тарифа',
              callback_data: BOT_CALLBACKS.ADMIN_PRICING_TARIFFS,
            },
          ],
          ...configuredVersions.map((version) => [
            {
              text: `➖ ${version.displayName} · v${version.version}`,
              callback_data: `admin:pricing:remove-tariff:${version.id}`,
            },
          ]),
          [
            {
              text: '⏱ Настроить срок расчёта',
              callback_data: BOT_CALLBACKS.ADMIN_PRICING_VALIDITY,
            },
          ],
          [
            {
              text: '📐 Доплаты за чертежи',
              callback_data: 'admin:pricing:rules:drawing',
            },
          ],
          [
            {
              text: '🖊 Доплаты за инструменты',
              callback_data: 'admin:pricing:rules:tool',
            },
          ],
          [
            {
              text: '📄 Доплаты за носители',
              callback_data: 'admin:pricing:rules:media',
            },
          ],
          [
            {
              text: '✍️ Коэффициенты почерка',
              callback_data: 'admin:pricing:rules:handwriting',
            },
          ],
          [
            {
              text: '👤 Подготовка своего почерка',
              callback_data: 'admin:pricing:rules:handwritingSetup',
            },
          ],
          [
            {
              text: '⚡ Коэффициент Express',
              callback_data: 'admin:pricing:urgency',
            },
          ],
          [
            {
              text: 'Округление HALF_UP · 0',
              callback_data: 'admin:pricing:round:HALF_UP:0',
            },
            {
              text: 'HALF_UP · 2',
              callback_data: 'admin:pricing:round:HALF_UP:2',
            },
          ],
          [
            {
              text: 'Округление UP · 0',
              callback_data: 'admin:pricing:round:UP:0',
            },
            { text: 'UP · 2', callback_data: 'admin:pricing:round:UP:2' },
          ],
          [
            {
              text: '🔎 Проверить и показать diff',
              callback_data: BOT_CALLBACKS.ADMIN_PRICING_PREVIEW,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_PRICING,
      ),
    );
  }

  private async showPricingRules(
    update: ParsedBotUpdate,
    kind: PricingRuleKind,
  ): Promise<BotResponse> {
    const snapshot = await this.catalogQuery?.getPricingRulesSnapshot();
    const draftRules = this.record(snapshot?.draft?.rules);
    const mapNames: Record<PricingRuleKind, string> = {
      drawing: 'drawingPricesByTypeAndComplexity',
      tool: 'toolChargesByToolAndCategory',
      media: 'mediaPrices',
      handwriting: 'handwritingCoefficients',
      handwritingSetup: 'customHandwritingSetupPrices',
    };
    const values = this.record(draftRules?.[mapNames[kind]]) ?? {};
    if (kind === 'drawing') {
      const typeLabels: Record<DrawingType, string> = {
        SKETCH: 'Эскиз',
        DRAWING: 'Чертёж',
      };
      const complexityLabels: Record<DrawingComplexity, string> = {
        SIMPLE: 'простой',
        MEDIUM: 'средний',
        COMPLEX: 'сложный',
      };
      const rows = Object.values(DrawingType).flatMap((type) =>
        Object.values(DrawingComplexity).map((complexity) => {
          const key = `${type}:${complexity}`;
          return [
            {
              text: `${typeLabels[type]} · ${complexityLabels[complexity]} · ${this.ruleValue(values[key])}`,
              callback_data: `admin:pricing:rule:d:${type}:${complexity}`,
            },
          ];
        }),
      );
      return this.pricingRulesScreen(
        update,
        '📐 Доплаты за чертежи',
        'Цена применяется к каждому подтверждённому чертежу сверх включённого в тариф количества.',
        rows,
      );
    }
    if (kind === 'tool') {
      const tools = (await this.catalogQuery?.listTools()) ?? [];
      return this.pricingRulesScreen(
        update,
        '🖊 Доплаты за инструменты',
        tools.length === 0
          ? 'Нет активных инструментов. Сначала активируйте инструмент в каталоге.'
          : 'Выберите инструмент, затем категорию содержимого. Текущее значение будет показано перед вводом.',
        tools.map((tool) => [
          {
            text: tool.displayName,
            callback_data: `admin:pricing:tool:${tool.id}`,
          },
        ]),
      );
    }
    if (kind === 'media') {
      const media = (await this.catalogQuery?.listMediaTypes()) ?? [];
      return this.pricingRulesScreen(
        update,
        '📄 Доплаты за носители',
        media.length === 0
          ? 'Нет активных носителей. Сначала активируйте носитель в каталоге.'
          : 'Цена 0 означает явно бесплатный носитель и позволяет показать его клиенту.',
        media.map((item) => [
          {
            text: `${item.displayName} · ${this.ruleValue(values[item.id])}`,
            callback_data: `admin:pricing:rule:m:${item.id}`,
          },
        ]),
      );
    }
    const profiles = (
      (await this.catalogQuery?.listActiveHandwritingProfilesForAdmin()) ?? []
    ).filter(
      (profile) =>
        kind !== 'handwritingSetup' ||
        profile.type === HandwritingProfileType.CUSTOM,
    );
    const defaultCustomRow = [
      {
        text: `${kind === 'handwriting' ? 'Коэффициент своего почерка' : 'Подготовка своего почерка один раз'} · ${this.ruleValue(values[CUSTOM_HANDWRITING_PRICING_KEY], kind === 'handwriting')}`,
        callback_data: `admin:pricing:rule:${kind === 'handwriting' ? 'h' : 's'}:${CUSTOM_HANDWRITING_PRICING_KEY}`,
      },
    ];
    return this.pricingRulesScreen(
      update,
      kind === 'handwriting'
        ? '✍️ Коэффициенты почерка'
        : '👤 Подготовка своего почерка',
      profiles.length === 0
        ? 'Нет подходящих активных профилей почерка.'
        : kind === 'handwriting'
          ? 'Коэффициент должен быть не меньше 1.'
          : 'Одноразовая стоимость подготовки применяется к индивидуальному профилю.',
      [
        defaultCustomRow,
        ...profiles.map((profile) => [
          {
            text: `${profile.name} · ${this.ruleValue(values[profile.id], kind === 'handwriting')}`,
            callback_data: `admin:pricing:rule:${kind === 'handwriting' ? 'h' : 's'}:${profile.id}`,
          },
        ]),
      ],
    );
  }

  private pricingRulesScreen(
    update: ParsedBotUpdate,
    title: string,
    description: string,
    rows: BotInlineKeyboard['inline_keyboard'],
  ): BotResponse {
    return this.screen(
      update,
      `<b>${title}</b>\n\n${description}\n\nЗначения берутся из текущего черновика. Изменения попадут клиенту только после preview и отдельной публикации.`,
      navigationKeyboard(rows, BOT_CALLBACKS.ADMIN_PRICING_DRAFT),
    );
  }

  private async showToolRuleCategories(
    update: ParsedBotUpdate,
    toolId: string,
  ): Promise<BotResponse> {
    const tool = await this.catalogQuery?.getAdminTool(toolId);
    if (tool === null || tool === undefined) {
      throw new NotFoundException('Tool not found');
    }
    const snapshot = await this.catalogQuery?.getPricingRulesSnapshot();
    const draftRules = this.record(snapshot?.draft?.rules);
    const values = this.record(draftRules?.toolChargesByToolAndCategory) ?? {};
    return this.screen(
      update,
      `<b>🖊 ${escapeHtml(tool.displayName)}</b>\n\nВыберите категорию содержимого.`,
      navigationKeyboard(
        SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) => [
          {
            text: `${TOOL_CATEGORY_LABELS[category]} · ${this.ruleValue(values[`${tool.id}:${category}`])}`,
            callback_data: `admin:pricing:rule:t:${tool.id}:${category}`,
          },
        ]),
        'admin:pricing:rules:tool',
      ),
    );
  }

  private async beginPricingRuleInput(
    update: ParsedBotUpdate,
    user: User,
    kind: PricingRuleKind,
    key: string,
  ): Promise<BotResponse> {
    if (this.pricingConfiguration === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const draft = await this.pricingConfiguration.createDraft(user);
    const snapshot = await this.catalogQuery?.getPricingRulesSnapshot();
    const mapNames: Record<PricingRuleKind, string> = {
      drawing: 'drawingPricesByTypeAndComplexity',
      tool: 'toolChargesByToolAndCategory',
      media: 'mediaPrices',
      handwriting: 'handwritingCoefficients',
      handwritingSetup: 'customHandwritingSetupPrices',
    };
    const draftValue = this.record(draft.rules)?.[mapNames[kind]];
    const publishedValue = this.record(snapshot?.published?.rules)?.[
      mapNames[kind]
    ];
    const current = this.record(draftValue)?.[key];
    const published = this.record(publishedValue)?.[key];
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
      step: 'pricingRule',
      draftId: draft.id,
      kind,
      key,
    });
    return this.screen(
      update,
      [
        '<b>Изменить правило прайса</b>',
        '',
        `Текущее значение в черновике: ${this.ruleValue(current, kind === 'handwriting')}`,
        `Опубликовано: ${this.ruleValue(published, kind === 'handwriting')}`,
        '',
        kind === 'handwriting'
          ? 'Введите коэффициент не меньше 1, до четырёх знаков после точки или запятой.'
          : 'Введите сумму в сомах: 0 означает явно бесплатную опцию.',
      ].join('\n'),
      navigationKeyboard(
        current === undefined
          ? []
          : [
              [
                {
                  text: '🗑 Удалить правило',
                  callback_data: 'admin:pricing:rule:remove',
                },
              ],
            ],
        `admin:pricing:rules:${kind}`,
      ),
    );
  }

  private async removePricingRule(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
      flow?.step !== 'pricingRule' ||
      typeof flow.draftId !== 'string' ||
      typeof flow.kind !== 'string' ||
      typeof flow.key !== 'string'
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.updatePricingRule(
      user,
      flow.draftId,
      flow.kind as PricingRuleKind,
      flow.key,
      null,
    );
    const kind = flow.kind as PricingRuleKind;
    await this.clearFlow(user.id);
    return this.showPricingRules(update, kind);
  }

  private async updatePricingRule(
    user: User,
    draftId: string,
    kind: PricingRuleKind,
    key: string,
    value: string | null,
  ): Promise<void> {
    if (this.pricingConfiguration === undefined) {
      throw new ServiceUnavailableException();
    }
    if (kind === 'drawing') {
      const [type, complexity] = key.split(':');
      await this.pricingConfiguration.setDrawingPrice(
        user,
        draftId,
        type as DrawingType,
        complexity as DrawingComplexity,
        value,
      );
      return;
    }
    if (kind === 'tool') {
      const separator = key.lastIndexOf(':');
      await this.pricingConfiguration.setToolCharge(
        user,
        draftId,
        key.slice(0, separator),
        key.slice(separator + 1) as ContentCategory,
        value,
      );
      return;
    }
    if (kind === 'media') {
      await this.pricingConfiguration.setMediaPrice(user, draftId, key, value);
      return;
    }
    if (kind === 'handwriting') {
      await this.pricingConfiguration.setHandwritingCoefficient(
        user,
        draftId,
        key,
        value,
      );
      return;
    }
    await this.pricingConfiguration.setCustomHandwritingSetupPrice(
      user,
      draftId,
      key,
      value,
    );
  }

  private ruleValue(value: unknown, coefficient = false): string {
    return typeof value === 'string'
      ? coefficient
        ? `×${value}`
        : formatKgs(value)
      : 'не настроено';
  }

  /** Confirmation before the administrator wipes their own orders. */
  private async showPurgeOwnOrders(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.ownOrdersPurge === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const count = await this.ownOrdersPurge.countOwn(user);
    if (count === 0) {
      return this.screen(
        update,
        '<b>🧹 Удалить мои заказы</b>\n\nУ вас нет своих заказов — удалять нечего.',
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_OPEN),
      );
    }
    return this.screen(
      update,
      [
        '<b>🧹 Удалить мои заказы</b>',
        '',
        `Будет удалено ваших заказов: <b>${count}</b>.`,
        'Вместе с ними удалятся файлы, анализы, счета и оплаты, компиляции, производственные задания, архивы и выдачи этих заказов.',
        '',
        'Заказы других клиентов не затрагиваются.',
        '',
        '<b>⚠️ Действие необратимо.</b>',
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: `🗑 Да, удалить ${count}`,
              callback_data: BOT_CALLBACKS.ADMIN_PURGE_OWN_ORDERS_CONFIRM,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async purgeOwnOrders(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.ownOrdersPurge === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const result = await this.ownOrdersPurge.purgeOwn(user);
    // the session may still point at a deleted order
    await this.clearSession(user.id);
    this.logger.info(
      { userId: user.id, orders: result.orders },
      'Administrator purged own orders',
    );
    return this.screen(
      update,
      `<b>✅ Заказы удалены</b>\n\nУдалено ваших заказов: <b>${result.orders}</b>.\nТеперь свои шрифты можно удалить в разделе «Мои шрифты».`,
      navigationKeyboard(
        [
          [
            {
              text: '✍️ Мои шрифты',
              callback_data: BOT_CALLBACKS.MY_HANDWRITINGS,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  /**
   * «📦 Заказы»: every order, newest first, or the ones the administrator
   * searched for. While the screen is open a typed message is a search.
   */
  private async showAdminOrders(
    update: ParsedBotUpdate,
    user: User,
    search: string | null,
    page: number,
  ): Promise<BotResponse> {
    if (!(await this.adminGuard.canActivate(user.telegramId))) {
      return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const query = search === null ? null : parseAdminOrderQuery(search);
    await this.setSession(
      user.id,
      BotSessionState.ADMIN_AWAITING_ORDER_SEARCH,
      undefined,
      undefined,
      { search },
    );
    const header = ['<b>📦 Заказы</b>', ''];
    if (search !== null && query === null) {
      return this.screen(
        update,
        [
          ...header,
          `Не понял запрос «${escapeHtml(search.slice(0, 64))}».`,
          '',
          ADMIN_ORDER_SEARCH_HINT,
        ].join('\n'),
        navigationKeyboard(
          [[{ text: '📋 Все заказы', callback_data: 'admin:orders:p:0' }]],
          BOT_CALLBACKS.ADMIN_OPEN,
        ),
      );
    }
    const where = query === null ? {} : await this.adminOrderWhere(query);
    const [total, orders] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: page * ADMIN_ORDERS_PAGE_SIZE,
        take: ADMIN_ORDERS_PAGE_SIZE,
        select: {
          id: true,
          publicId: true,
          status: true,
          createdAt: true,
          user: {
            select: {
              id: true,
              telegramId: true,
              username: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      }),
    ]);
    // one match: straight to the order
    if (query !== null && total === 1 && orders.length === 1) {
      return this.showAdminOrder(update, user, orders[0]!.id);
    }
    const pages = Math.max(1, Math.ceil(total / ADMIN_ORDERS_PAGE_SIZE));
    const lines = [
      ...header,
      search === null
        ? `Всего заказов: ${total}`
        : `По запросу «${escapeHtml(search.trim())}» найдено: ${total}`,
      ...(total > ADMIN_ORDERS_PAGE_SIZE
        ? [`Страница ${page + 1} из ${pages}`]
        : []),
      '',
      ...orders.map(
        (order) =>
          `<code>${escapeHtml(order.publicId.slice(0, 8))}</code> · ${this.orderStatus(order.status)} · ${formatAdminDate(order.createdAt)}\n   ${clientLabel(order.user)}`,
      ),
      ...(orders.length === 0 ? ['Заказов нет.'] : []),
      '',
      ADMIN_ORDER_SEARCH_HINT,
    ];
    const paging = [
      ...(page > 0
        ? [{ text: '⬅️ Новее', callback_data: `admin:orders:p:${page - 1}` }]
        : []),
      ...(page + 1 < pages
        ? [{ text: 'Старее ➡️', callback_data: `admin:orders:p:${page + 1}` }]
        : []),
    ];
    return this.screen(
      update,
      lines.join('\n'),
      navigationKeyboard(
        [
          ...orders.map((order) => [
            {
              text: `📦 ${order.publicId.slice(0, 8)} · ${clientShort(order.user)}`,
              callback_data: `admin:orders:v:${order.id}`,
            },
          ]),
          ...(paging.length > 0 ? [paging] : []),
          ...(search === null
            ? []
            : [[{ text: '📋 Все заказы', callback_data: 'admin:orders:all' }]]),
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  /** Orders matching a parsed search: order IDs or the client's IDs. */
  private async adminOrderWhere(
    query: AdminOrderQuery,
  ): Promise<Prisma.OrderWhereInput> {
    const conditions: Prisma.OrderWhereInput[] = [];
    if (query.publicId !== undefined)
      conditions.push({ publicId: query.publicId });
    if (query.publicIdPrefix !== undefined) {
      // the public ID is a UUID column: match its text form
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "orders"
        WHERE "public_id"::text LIKE ${`${query.publicIdPrefix}%`}
        LIMIT 200`;
      if (rows.length > 0)
        conditions.push({ id: { in: rows.map((row) => row.id) } });
    }
    if (query.internalId !== undefined) {
      conditions.push({ id: query.internalId }, { userId: query.internalId });
    }
    if (query.telegramId !== undefined) {
      conditions.push({ user: { telegramId: query.telegramId } });
    }
    if (query.username !== undefined) {
      conditions.push({
        user: { username: { equals: query.username, mode: 'insensitive' } },
      });
    }
    return conditions.length === 0 ? { id: '' } : { OR: conditions };
  }

  /** One order for the administrator, with the client's Telegram identity. */
  private async showAdminOrder(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    if (!(await this.adminGuard.canActivate(user.telegramId))) {
      return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        user: true,
        tariffVersion: { select: { displayName: true } },
        selectedMediaType: { select: { displayName: true } },
        handwritingProfile: { select: { name: true } },
        invoices: {
          orderBy: { createdAt: 'asc' },
          select: { kind: true, status: true, amountKgs: true },
        },
        productionJobs: {
          orderBy: { createdAt: 'asc' },
          select: { kind: true, status: true },
        },
        deliveries: {
          orderBy: { createdAt: 'asc' },
          select: { type: true, status: true },
        },
        analyses: {
          where: { status: 'COMPLETED', orderFile: { isCurrent: true } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { pageCount: true, a5PageCount: true },
        },
      },
    });
    if (order === null) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const client = order.user;
    const analysis = order.analyses[0];
    const lines = [
      `<b>📦 Заказ</b> <code>${escapeHtml(order.publicId)}</code>`,
      '',
      `Статус: <b>${this.orderStatus(order.status)}</b>`,
      `Создан: ${formatAdminDate(order.createdAt)}`,
      ...(order.requestedDeadline === null
        ? []
        : [`Срок: ${formatAdminDate(order.requestedDeadline)}`]),
      '',
      '<b>Клиент</b>',
      clientLabel(client),
      `Telegram ID: <code>${client.telegramId.toString()}</code>`,
      `Аккаунт: <code>${escapeHtml(client.id)}</code>`,
      ...(client.isBlocked ? ['⛔ Заблокирован'] : []),
      '',
      '<b>Параметры</b>',
      `Тариф: ${escapeHtml(order.tariffVersion?.displayName ?? '—')}`,
      `Носитель: ${escapeHtml(order.selectedMediaType?.displayName ?? '—')}`,
      `Почерк: ${escapeHtml(order.handwritingProfile?.name ?? '—')} · ${order.writingStyle === 'CURSIVE' ? 'пропись' : 'печатный'}`,
      ...(analysis === undefined
        ? []
        : [
            `Страниц: ${analysis.pageCount ?? '—'}${analysis.a5PageCount === null ? '' : ` (A5: ${analysis.a5PageCount})`}`,
          ]),
      '',
      '<b>Счета</b>',
      ...(order.invoices.length === 0
        ? ['—']
        : order.invoices.map(
            (invoice) =>
              `${invoice.kind === 'INITIAL' ? 'Основной' : 'Доплата'} · ${formatKgs(invoice.amountKgs.toString())} · ${ADMIN_INVOICE_STATUS[invoice.status] ?? invoice.status}`,
          )),
      ...(order.productionJobs.length === 0
        ? []
        : [
            '',
            `<b>Производство:</b> ${order.productionJobs
              .map((job) => ADMIN_PRODUCTION_STATUS[job.status] ?? job.status)
              .join(', ')}`,
          ]),
      ...(order.deliveries.length === 0
        ? []
        : [
            `<b>Выдача:</b> ${order.deliveries
              .map(
                (delivery) =>
                  `${delivery.type === 'CLIENT_NOTEBOOK_INTAKE' ? 'приём тетради' : 'выдача'} — ${ADMIN_DELIVERY_STATUS[delivery.status] ?? delivery.status}`,
              )
              .join(', ')}`,
          ]),
    ];
    return this.screen(
      update,
      lines.join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '📋 Скопировать ID заказа',
              copy_text: { text: order.publicId },
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_ORDERS,
      ),
    );
  }

  private showAdminPlaceholder(
    update: ParsedBotUpdate,
    title: string,
    description: string,
  ): BotResponse {
    return this.screen(
      update,
      `<b>${title}</b>\n\n${description}`,
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_OPEN),
    );
  }

  private async showPendingPayments(
    update: ParsedBotUpdate,
  ): Promise<BotResponse> {
    const attempts = await this.prisma.paymentAttempt.findMany({
      where: { status: 'UNDER_REVIEW' },
      orderBy: { submittedAt: 'asc' },
      take: 10,
      include: {
        invoice: {
          include: {
            order: {
              include: { user: true, tariffVersion: true },
            },
          },
        },
      },
    });
    if (attempts.length === 0) {
      return this.screen(
        update,
        '<b>💳 Проверка оплат</b>\n\nНовых платежей на проверке нет.',
        navigationKeyboard(
          [
            [
              {
                text: '🔄 Обновить',
                callback_data: BOT_CALLBACKS.ADMIN_PAYMENTS,
              },
            ],
          ],
          BOT_CALLBACKS.ADMIN_OPEN,
        ),
      );
    }
    const rows = attempts.map((attempt) => [
      {
        text: `${attempt.method === PaymentMethod.BANK_CARD ? '💳' : '₮'} ${attempt.invoice.order.publicId.slice(0, 8)} · ${formatKgs(attempt.invoice.amountKgs)}`,
        callback_data: `admin:pay:view:${attempt.id}`,
      },
    ]);
    return this.screen(
      update,
      `<b>💳 Проверка оплат</b>\n\nОжидают решения: ${attempts.length}. Сначала откройте платёж и сверьте доказательство, затем подтвердите или отклоните.`,
      navigationKeyboard(rows, BOT_CALLBACKS.ADMIN_OPEN),
    );
  }

  private async handleAdminPaymentAction(
    update: ParsedBotUpdate,
    user: User,
    action: 'view' | 'confirm' | 'sconfirm' | 'receipt',
    attemptId: string,
  ): Promise<BotResponse> {
    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { id: attemptId },
      include: {
        invoice: {
          include: {
            order: {
              include: { user: true, tariffVersion: true },
            },
          },
        },
        receiptFile: true,
      },
    });
    if (attempt === null) throw new NotFoundException();
    const ownOrder = attempt.invoice.order.userId === user.id;
    if (action === 'confirm' || action === 'sconfirm') {
      if (this.paymentReview === undefined) {
        return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
      }
      if (
        action === 'confirm' &&
        ownOrder &&
        this.paymentSelfReviewPolicy === 'ALLOW_WITH_CONFIRMATION'
      ) {
        return this.selfReviewConfirmationScreen(
          update,
          attempt.invoice.order.publicId,
          attempt.id,
          {
            text: '✅ Да, подтвердить',
            callback_data: `admin:pay:sconfirm:${attempt.id}`,
          },
        );
      }
      // Under FORBID the domain service refuses an own payment with
      // PAYMENT_SELF_REVIEW_FORBIDDEN; the error handler explains why.
      await this.paymentReview.confirm(user, attempt.publicId, {
        allowSelfReview:
          action === 'sconfirm' &&
          this.paymentSelfReviewPolicy === 'ALLOW_WITH_CONFIRMATION',
      });
      return this.screen(
        update,
        '<b>✅ Оплата подтверждена</b>\n\nЗаказ переведён в оплаченный статус доменным сервисом. Повторное подтверждение безопасно и не создаст вторую оплату.',
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_PAYMENTS),
      );
    }
    if (action === 'receipt') {
      if (this.payments === undefined || attempt.receiptFile === null) {
        return this.acknowledge(
          update,
          'Файл подтверждения для этого платежа отсутствует.',
        );
      }
      const body = await this.payments.openReceiptForAdmin(
        user,
        attempt.publicId,
      );
      const orderRef = attempt.invoice.order.publicId.slice(0, 8);
      if (attempt.receiptFile.type === 'PAYMENT_SCREENSHOT') {
        const extension =
          attempt.receiptFile.detectedMimeType === 'image/png'
            ? 'png'
            : attempt.receiptFile.detectedMimeType === 'image/webp'
              ? 'webp'
              : 'jpg';
        return {
          ...this.reply(update, `Скриншот перевода USDT, заказ ${orderRef}.`),
          photo: {
            body,
            filename: `screenshot-${attempt.publicId}.${extension}`,
          },
        };
      }
      return {
        ...this.reply(update, `PDF-чек заказа ${orderRef}.`),
        document: { body, filename: `receipt-${attempt.publicId}.pdf` },
      };
    }
    const client = attempt.invoice.order.user;
    const tariff = attempt.invoice.order.tariffVersion;
    const snapshot = readPaymentDetailsSnapshot(
      attempt.invoice.paymentDetailsSnapshot,
    );
    // ISSUED invoices never re-read the configuration: the admin sees the
    // snapshot the client paid by and which version it came from.
    const versionLine = await this.invoiceDetailsVersionLine(snapshot);
    const evidence: string[] = [];
    if (attempt.method === PaymentMethod.BANK_CARD) {
      evidence.push(
        `Карта счёта: ${maskCardNumber(snapshot.cardNumber)}${snapshot.recipient === null ? '' : ` · ${escapeHtml(snapshot.recipient)}`}`,
        attempt.receiptFile === null
          ? 'PDF-чек отсутствует'
          : 'PDF-чек прикреплён',
      );
    } else {
      const invoice = attempt.invoice;
      evidence.push(
        `Ожидается: <b>${invoice.amountUsdt === null ? '—' : paymentViews.formatUsdt(invoice.amountUsdt)}</b> (= ${paymentViews.formatKgsCode(invoice.amountKgs)})`,
        `Курс счёта: 1 USDT = ${invoice.exchangeRate === null ? '—' : paymentViews.formatRate(invoice.exchangeRate)} KGS${invoice.exchangeRateSource === null ? '' : ` (${escapeHtml(invoice.exchangeRateSource)})`}`,
        `Кошелёк счёта: <code>${escapeHtml(snapshot.walletAddress ?? '—')}</code>`,
        attempt.transactionHash === null
          ? 'TXID отсутствует'
          : `TXID: <code>${escapeHtml(attempt.transactionHash)}</code>\n<a href="https://tronscan.org/#/transaction/${escapeHtml(attempt.transactionHash)}">Открыть в Tronscan</a>`,
        attempt.receiptFile === null
          ? 'Скриншот отсутствует'
          : 'Скриншот прикреплён',
      );
    }
    const rows: BotInlineKeyboard['inline_keyboard'] = [];
    if (attempt.receiptFile !== null) {
      rows.push([
        {
          text:
            attempt.receiptFile.type === 'PAYMENT_SCREENSHOT'
              ? '🖼 Открыть скриншот'
              : '📄 Открыть PDF-чек',
          callback_data: `admin:pay:receipt:${attempt.id}`,
        },
      ]);
    }
    const decisionsHidden =
      ownOrder && this.paymentSelfReviewPolicy === 'FORBID';
    if (!decisionsHidden) {
      rows.push([
        {
          text: '✅ Подтвердить',
          callback_data: `admin:pay:confirm:${attempt.id}`,
        },
      ]);
    }
    const rejectionRows: BotInlineKeyboard['inline_keyboard'] = [
      [
        {
          text: '❌ Нечитаемый чек',
          callback_data: `admin:pay:reject:u:${attempt.id}`,
        },
      ],
      [
        {
          text: '❌ Неверная сумма',
          callback_data: `admin:pay:reject:a:${attempt.id}`,
        },
      ],
      [
        {
          text: '❌ Неверный получатель',
          callback_data: `admin:pay:reject:p:${attempt.id}`,
        },
      ],
      [
        {
          text: '❌ Неверная сеть',
          callback_data: `admin:pay:reject:n:${attempt.id}`,
        },
      ],
      [
        {
          text: '❌ Транзакция не найдена',
          callback_data: `admin:pay:reject:t:${attempt.id}`,
        },
      ],
    ];
    if (!decisionsHidden) rows.push(...rejectionRows);
    const ownOrderNotice = !ownOrder
      ? []
      : decisionsHidden
        ? [
            '',
            '⚠️ Это оплата вашего заказа — её должен проверить другой администратор.',
          ]
        : [
            '',
            '⚠️ Это оплата вашего собственного заказа: решение потребует дополнительного подтверждения.',
          ];
    return this.screen(
      update,
      [
        '<b>💳 Проверка оплаты</b>',
        '',
        `Заказ: <code>${escapeHtml(attempt.invoice.order.publicId)}</code>`,
        `Клиент: ${escapeHtml([client.firstName, client.lastName].filter(Boolean).join(' ') || 'без имени')}`,
        `Username: ${client.username === null ? 'не указан' : `@${escapeHtml(client.username)}`}`,
        `Тариф: ${tariff === null ? 'не указан' : escapeHtml(tariff.displayName)}`,
        `Сумма счёта: ${formatKgs(attempt.invoice.amountKgs)}`,
        `Метод: ${attempt.method === PaymentMethod.BANK_CARD ? 'банковская карта' : 'USDT TRC20'}`,
        `Отправлено: ${formatBishkekDate(attempt.submittedAt)}`,
        versionLine,
        ...evidence,
        '',
        '<b>Подтверждай только после ручной сверки суммы и получателя.</b>',
        ...ownOrderNotice,
      ].join('\n'),
      navigationKeyboard(rows, BOT_CALLBACKS.ADMIN_PAYMENTS),
    );
  }

  private async rejectAdminPayment(
    update: ParsedBotUpdate,
    user: User,
    attemptId: string,
    reasonCode: string,
    selfReviewConfirmed = false,
  ): Promise<BotResponse> {
    if (this.paymentReview === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { id: attemptId },
      select: {
        id: true,
        publicId: true,
        invoice: {
          select: { order: { select: { userId: true, publicId: true } } },
        },
      },
    });
    if (attempt === null) throw new NotFoundException();
    const reasons: Record<string, PaymentRejectionReason> = {
      u: PaymentRejectionReason.UNREADABLE_RECEIPT,
      a: PaymentRejectionReason.AMOUNT_MISMATCH,
      p: PaymentRejectionReason.WRONG_RECIPIENT,
      n: PaymentRejectionReason.WRONG_NETWORK,
      t: PaymentRejectionReason.TRANSACTION_NOT_FOUND,
    };
    const reason = reasons[reasonCode];
    if (reason === undefined) throw new BadRequestException();
    const selfReviewAllowed =
      this.paymentSelfReviewPolicy === 'ALLOW_WITH_CONFIRMATION';
    if (
      !selfReviewConfirmed &&
      selfReviewAllowed &&
      attempt.invoice.order.userId === user.id
    ) {
      return this.selfReviewConfirmationScreen(
        update,
        attempt.invoice.order.publicId,
        attempt.id,
        {
          text: '❌ Да, отклонить',
          callback_data: `admin:pay:sreject:${reasonCode}:${attempt.id}`,
        },
      );
    }
    await this.paymentReview.reject(user, attempt.publicId, reason, undefined, {
      allowSelfReview: selfReviewConfirmed && selfReviewAllowed,
    });
    return this.screen(
      update,
      '<b>❌ Оплата отклонена</b>\n\nПричина сохранена. Клиент получит результат через очередь уведомлений.',
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_PAYMENTS),
    );
  }

  /**
   * Second step for a payment of the admin's own order: with a single admin
   * there is no second reviewer, so the decision is taken only after an
   * explicit confirmation and is audited as a self-review.
   */
  private selfReviewConfirmationScreen(
    update: ParsedBotUpdate,
    orderPublicId: string,
    attemptId: string,
    confirm: BotInlineButton,
  ): BotResponse {
    return this.screen(
      update,
      [
        `<b>⚠️ Это оплата вашего собственного заказа <code>#${escapeHtml(orderPublicId)}</code>.</b>`,
        '',
        'Второго проверяющего нет, поэтому решение будет принято вами и отмечено в журнале как самопроверка.',
      ].join('\n'),
      {
        inline_keyboard: [
          [confirm],
          [{ text: '↩️ Назад', callback_data: `admin:pay:view:${attemptId}` }],
        ],
      },
    );
  }

  private async showSystemStatus(
    update: ParsedBotUpdate,
  ): Promise<BotResponse> {
    const [
      pendingDocuments,
      failedNotifications,
      draftPricing,
      failedDocuments,
      failedPayments,
      failedCompilations,
      failedArchives,
      failedDeliveries,
      failedHandwritings,
      exhaustedOutbox,
      oldestFailure,
      documentFailure,
      paymentFailure,
      compilationFailure,
      archiveFailure,
      deliveryFailure,
      handwritingFailure,
      notificationFailure,
    ] = await Promise.all([
      this.prisma.documentJob.count({ where: { status: 'PENDING' } }),
      this.prisma.telegramNotification.count({ where: { status: 'FAILED' } }),
      this.prisma.pricingConfigurationVersion.findFirst({
        where: { status: 'DRAFT' },
        orderBy: { version: 'desc' },
        select: { version: true },
      }),
      this.prisma.documentJob.count({ where: { status: 'FAILED' } }),
      this.prisma.paymentJob.count({ where: { status: 'FAILED' } }),
      this.prisma.compilationJob.count({ where: { status: 'FAILED' } }),
      this.prisma.archiveJob.count({ where: { status: 'FAILED' } }),
      this.prisma.deliveryJob.count({ where: { status: 'FAILED' } }),
      this.prisma.handwritingPreparation.count({ where: { status: 'FAILED' } }),
      this.prisma.outboxMessage.count({
        where: { processedAt: null, attempts: { gte: 10 } },
      }),
      this.prisma.outboxMessage.findFirst({
        where: { processedAt: null, attempts: { gte: 10 } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          eventType: true,
          lastErrorCode: true,
          createdAt: true,
        },
      }),
      this.prisma.documentJob.findFirst({
        where: { status: 'FAILED' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          lastErrorCode: true,
          createdAt: true,
          analysis: { select: { order: { select: { publicId: true } } } },
        },
      }),
      this.prisma.paymentJob.findFirst({
        where: {
          status: 'FAILED',
          type: {
            in: [
              'EXPIRE_INVOICE',
              'SEND_PAYMENT_REVIEW_NOTIFICATION',
              'SEND_PAYMENT_RESULT_NOTIFICATION',
            ],
          },
        },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          lastErrorCode: true,
          createdAt: true,
          invoice: { select: { order: { select: { publicId: true } } } },
        },
      }),
      this.prisma.compilationJob.findFirst({
        where: { status: 'FAILED' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          lastErrorCode: true,
          createdAt: true,
          compilation: { select: { order: { select: { publicId: true } } } },
        },
      }),
      this.prisma.archiveJob.findFirst({
        where: { status: 'FAILED' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          lastErrorCode: true,
          createdAt: true,
          archive: { select: { order: { select: { publicId: true } } } },
        },
      }),
      this.prisma.deliveryJob.findFirst({
        where: { status: 'FAILED' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          lastErrorCode: true,
          createdAt: true,
          delivery: { select: { order: { select: { publicId: true } } } },
        },
      }),
      this.prisma.handwritingPreparation.findFirst({
        where: { status: 'FAILED' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          errorCode: true,
          createdAt: true,
          profile: { select: { name: true } },
        },
      }),
      this.prisma.telegramNotification.findFirst({
        where: { status: 'FAILED' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          lastErrorCode: true,
          createdAt: true,
          documentAnalysis: {
            select: { order: { select: { publicId: true } } },
          },
        },
      }),
    ]);
    const retryRows = [
      documentFailure === null
        ? null
        : {
            kind: 'doc',
            id: documentFailure.id,
            label: `DOCX ${documentFailure.analysis.order.publicId}`,
          },
      paymentFailure === null
        ? null
        : {
            kind: 'pay',
            id: paymentFailure.id,
            label: `Оплата ${paymentFailure.invoice?.order.publicId ?? 'без заказа'}`,
          },
      compilationFailure === null
        ? null
        : {
            kind: 'cmp',
            id: compilationFailure.id,
            label: `Компиляция ${compilationFailure.compilation.order.publicId}`,
          },
      archiveFailure === null
        ? null
        : {
            kind: 'arc',
            id: archiveFailure.id,
            label: `Архив ${archiveFailure.archive.order.publicId}`,
          },
      deliveryFailure === null
        ? null
        : {
            kind: 'del',
            id: deliveryFailure.id,
            label: `Выдача ${deliveryFailure.delivery.order.publicId}`,
          },
      handwritingFailure === null
        ? null
        : {
            kind: 'hw',
            id: handwritingFailure.id,
            label: `Почерк ${handwritingFailure.profile.name}`,
          },
      notificationFailure === null
        ? null
        : {
            kind: 'tg',
            id: notificationFailure.id,
            label: `Уведомление ${notificationFailure.documentAnalysis.order.publicId}`,
          },
      oldestFailure === null
        ? null
        : {
            kind: 'out',
            id: oldestFailure.id,
            label: `Outbox ${oldestFailure.eventType}`,
          },
    ].filter(
      (item): item is { kind: string; id: string; label: string } =>
        item !== null,
    );
    return this.screen(
      update,
      [
        '<b>📊 Состояние системы</b>',
        '',
        `DOCX ожидают обработки: ${pendingDocuments}`,
        `Ошибок Telegram-уведомлений: ${failedNotifications}`,
        '',
        '<b>Требуют вмешательства</b>',
        `DOCX jobs: ${failedDocuments}`,
        `Payment jobs: ${failedPayments}`,
        `Compilation jobs: ${failedCompilations}`,
        `Archive jobs: ${failedArchives}`,
        `Delivery jobs: ${failedDeliveries}`,
        `Handwriting jobs: ${failedHandwritings}`,
        `Outbox после лимита попыток: ${exhaustedOutbox}`,
        ...(oldestFailure === null
          ? []
          : [
              `Старейший outbox: ${escapeHtml(oldestFailure.eventType)} · ${formatBishkekDate(oldestFailure.createdAt)} · ${escapeHtml(oldestFailure.lastErrorCode ?? 'без кода')}`,
            ]),
        `Черновик прайса: ${draftPricing === null ? 'нет' : `v${draftPricing.version}`}`,
      ].join('\n'),
      navigationKeyboard(
        [
          ...retryRows.map((item) => [
            {
              text: `🔁 ${item.label}`,
              callback_data: `r:i:${item.kind}:${item.id}`,
            },
          ]),
          [
            {
              text: '🔄 Обновить',
              callback_data: BOT_CALLBACKS.ADMIN_SYSTEM,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async handleOperationalRetry(
    update: ParsedBotUpdate,
    admin: User,
    action: 'i' | 'c',
    kind: 'doc' | 'pay' | 'cmp' | 'arc' | 'del' | 'hw' | 'tg' | 'out',
    id: string,
  ): Promise<BotResponse> {
    if (action === 'i') {
      return this.screen(
        update,
        '<b>Повторить обработку?</b>\n\nСервер повторно проверит текущее бизнес-состояние. Счётчик и lease будут сброшены только для поддерживаемой идемпотентной задачи.',
        navigationKeyboard(
          [
            [
              {
                text: '✅ Повторить безопасно',
                callback_data: `r:c:${kind}:${id}`,
              },
            ],
          ],
          BOT_CALLBACKS.ADMIN_SYSTEM,
        ),
      );
    }
    const retried = await this.retryOperationalItem(admin, kind, id);
    if (!retried) {
      return {
        ...(await this.showSystemStatus(update)),
        callbackAnswer: 'Задача уже изменилась или повтор для неё небезопасен',
      };
    }
    return {
      ...(await this.showSystemStatus(update)),
      callbackAnswer: 'Задача возвращена в очередь',
    };
  }

  private async retryOperationalItem(
    admin: User,
    kind: 'doc' | 'pay' | 'cmp' | 'arc' | 'del' | 'hw' | 'tg' | 'out',
    id: string,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      let updated = 0;
      if (kind === 'doc') {
        const job = await transaction.documentJob.findFirst({
          where: { id, status: 'FAILED' },
          select: { analysisId: true, lastErrorCode: true },
        });
        const retryableCodes = new Set([
          'DOCUMENT_ANALYSIS_TEMPORARY_ERROR',
          'RENDERER_UNAVAILABLE',
          'RENDERER_TIMEOUT',
          'RENDERER_FAILED',
          'RENDERER_NO_OUTPUT',
          'DOCUMENT_JOB_LEASE_EXHAUSTED',
        ]);
        if (job !== null && retryableCodes.has(job.lastErrorCode ?? '')) {
          const result = await transaction.documentJob.updateMany({
            where: { id, status: 'FAILED' },
            data: {
              status: 'PENDING',
              attempts: 0,
              availableAt: new Date(),
              lockedAt: null,
              lastErrorCode: null,
            },
          });
          if (result.count === 1) {
            await transaction.documentAnalysis.update({
              where: { id: job.analysisId },
              data: {
                status: 'PENDING',
                failureCode: null,
                completedAt: null,
              },
            });
          }
          updated = result.count;
        }
      } else if (kind === 'cmp') {
        const job = await transaction.compilationJob.findFirst({
          where: { id, status: 'FAILED' },
          select: { compilationId: true },
        });
        if (job !== null) {
          const result = await transaction.compilationJob.updateMany({
            where: { id, status: 'FAILED' },
            data: {
              status: 'PENDING',
              attempts: 0,
              availableAt: new Date(),
              lockedAt: null,
              heartbeatAt: null,
              lastErrorCode: null,
            },
          });
          if (result.count === 1) {
            await transaction.compilation.updateMany({
              where: {
                id: job.compilationId,
                status: { in: ['FAILED', 'RUNNING'] },
              },
              data: {
                status: 'QUEUED',
                failureCode: null,
                failureDetails: Prisma.JsonNull,
                completedAt: null,
              },
            });
          }
          updated = result.count;
        }
      } else if (kind === 'pay') {
        const result = await transaction.paymentJob.updateMany({
          where: {
            id,
            status: 'FAILED',
            type: {
              in: [
                'EXPIRE_INVOICE',
                'SEND_PAYMENT_REVIEW_NOTIFICATION',
                'SEND_PAYMENT_RESULT_NOTIFICATION',
              ],
            },
          },
          data: {
            status: 'PENDING',
            attempts: 0,
            availableAt: new Date(),
            lockedAt: null,
            lastErrorCode: null,
          },
        });
        updated = result.count;
      } else if (kind === 'arc') {
        const job = await transaction.archiveJob.findFirst({
          where: { id, status: 'FAILED' },
          select: { archiveId: true, type: true },
        });
        const result = await transaction.archiveJob.updateMany({
          where: { id, status: 'FAILED' },
          data: {
            status: 'PENDING',
            attempts: 0,
            availableAt: new Date(),
            lockedAt: null,
            lastErrorCode: null,
          },
        });
        if (result.count === 1 && job !== null) {
          await transaction.archive.updateMany({
            where: {
              id: job.archiveId,
              status: job.type === 'GENERATE' ? 'GENERATING' : 'DELETING',
            },
            data: {
              status: job.type === 'GENERATE' ? 'FAILED' : 'DELETE_FAILED',
              failureCode: 'OPERATOR_RETRY',
              versionLock: { increment: 1 },
            },
          });
        }
        updated = result.count;
      } else if (kind === 'del') {
        const result = await transaction.deliveryJob.updateMany({
          where: { id, status: 'FAILED' },
          data: {
            status: 'PENDING',
            attempts: 0,
            availableAt: new Date(),
            lockedAt: null,
            lastErrorCode: null,
          },
        });
        updated = result.count;
      } else if (kind === 'hw') {
        const result = await transaction.handwritingPreparation.updateMany({
          where: { id, status: 'FAILED', storageKey: { not: null } },
          data: {
            status: 'PENDING',
            attempts: 0,
            availableAt: new Date(),
            lockedAt: null,
            errorCode: null,
          },
        });
        updated = result.count;
      } else if (kind === 'tg') {
        const result = await transaction.telegramNotification.updateMany({
          where: { id, status: 'FAILED' },
          data: {
            status: 'PENDING',
            attempts: 0,
            availableAt: new Date(),
            lockedAt: null,
            lastErrorCode: null,
          },
        });
        updated = result.count;
      } else {
        const result = await transaction.outboxMessage.updateMany({
          where: {
            id,
            processedAt: null,
            attempts: { gte: 10 },
            eventType: {
              in: [
                'payment.confirmed.v1',
                'handwriting.setup-paid.v1',
                'order.production-hold-released.v1',
                'delivery.ready.v1',
                'delivery.notebook-intake-required.v1',
                'delivery.notification-requested.v1',
                'invoice.expired.v1',
                'delivery.confirmed.v1',
              ],
            },
          },
          data: {
            attempts: 0,
            availableAt: new Date(),
            lastErrorCode: null,
          },
        });
        updated = result.count;
      }
      if (updated !== 1) return false;
      await transaction.adminAuditEvent.create({
        data: {
          actorUserId: admin.id,
          action: 'OPERATIONAL_JOB_RETRIED',
          entityType: kind === 'out' ? 'OutboxMessage' : 'BackgroundJob',
          entityId: id,
          metadata: { kind },
        },
      });
      return true;
    });
  }

  private async showCatalogReadiness(
    update: ParsedBotUpdate,
    page = 0,
  ): Promise<BotResponse> {
    if (this.catalogReadiness === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const report = await this.catalogReadiness.check();
    const pageSize = 8;
    const safePage = Math.max(
      0,
      Math.min(
        page,
        Math.max(0, Math.ceil(report.issues.length / pageSize) - 1),
      ),
    );
    const visible = report.issues.slice(
      safePage * pageSize,
      (safePage + 1) * pageSize,
    );
    const groupLabels: Record<string, string> = {
      FONTS: 'Шрифты',
      MEDIA: 'Носители',
      TOOLS: 'Инструменты',
      DRAWINGS: 'Рисунки',
      TARIFFS: 'Тарифы',
      SYSTEM: 'Система',
    };
    const groups = [
      ...new Set(visible.map((issue) => issue.group ?? 'SYSTEM')),
    ];
    const standardBlocked = report.issues.some(
      (issue) =>
        issue.severity === CatalogIssueSeverity.BLOCKING &&
        (issue.scope ?? 'STANDARD_ORDER') === 'STANDARD_ORDER',
    );
    const drawingBlocked = report.issues.some(
      (issue) =>
        issue.severity === CatalogIssueSeverity.BLOCKING &&
        issue.scope === 'DRAWING_ORDER',
    );
    const draftFixes = report.issues.filter(
      (issue) => issue.state === 'FIXED_IN_DRAFT',
    );
    const lines = [
      `<b>🩺 ${report.ready ? 'Каталог готов к заказам' : 'Каталог требует настройки'}</b>`,
      '',
      `Проверено: ${formatBishkekDate(report.checkedAt)}`,
      `Стандартные заказы: ${standardBlocked ? '❌ требуют настройки' : '✅ доступны'}`,
      `Заказы с рисунками: ${drawingBlocked ? '❌ требуют настройки' : report.issues.some((issue) => issue.scope === 'DRAWING_ORDER') ? '⚠️ требуют настройки цены' : '✅ доступны'}`,
      ...(draftFixes.length === 0
        ? []
        : [
            '',
            `ℹ️ Введённые цены найдены в неопубликованных изменениях (${draftFixes.length}). Чтобы они начали действовать, проверь и опубликуй прайс.`,
          ]),
      ...groups.flatMap((group) => [
        '',
        `<b>${groupLabels[group] ?? group}</b>`,
        ...visible
          .filter((issue) => (issue.group ?? 'SYSTEM') === group)
          .map(
            (issue) =>
              `${issue.state === 'FIXED_IN_DRAFT' ? '🟡' : issue.severity === CatalogIssueSeverity.WARNING ? '⚠️' : '❌'} ${escapeHtml(issue.title)}\n${escapeHtml(issue.explanation)}`,
          ),
      ]),
      ...(report.issues.length === 0
        ? [
            '',
            '✅ Тарифы: 3 из 3',
            '✅ Доплаты за графику: 6 из 6',
            '✅ Системные шрифты: Inter, Montserrat',
            `✅ Коэффициенты: Inter и Montserrat ×${CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.systemCoefficient.replace('.', ',')}; свой ×${CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.customDefaultCoefficient.replace('.', ',')}`,
          ]
        : []),
      ...(report.issues.length > pageSize
        ? [
            '',
            `<i>Страница ${safePage + 1} из ${Math.ceil(report.issues.length / pageSize)}.</i>`,
          ]
        : []),
    ];
    const repairRows = [
      ...new Map(
        visible.map((issue) => [
          `${issue.repairAction}:${issue.repairLabel}`,
          [
            {
              text: issue.repairLabel,
              callback_data: issue.repairAction,
            },
          ],
        ]),
      ).values(),
    ];
    return this.screen(
      update,
      lines.join('\n'),
      navigationKeyboard(
        [
          ...repairRows,
          ...(report.issues.length > pageSize
            ? [
                [
                  ...(safePage > 0
                    ? [
                        {
                          text: '◀️',
                          callback_data: `admin:catalog:readiness:p:${safePage - 1}`,
                        },
                      ]
                    : []),
                  {
                    text: 'Показать все проблемы',
                    callback_data: `admin:catalog:readiness:p:${safePage + 1 < Math.ceil(report.issues.length / pageSize) ? safePage + 1 : 0}`,
                  },
                ],
              ]
            : []),
          [
            {
              text: '🔄 Проверить снова',
              callback_data: BOT_CALLBACKS.ADMIN_CATALOG_READINESS,
            },
          ],
          [
            {
              text: '🧾 Диагностика catalog release',
              callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_DIAGNOSTICS,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async showCatalogReleaseDiagnostics(
    update: ParsedBotUpdate,
  ): Promise<BotResponse> {
    if (
      this.catalogBootstrap === undefined ||
      this.catalogReadiness === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const [diagnostics, readiness] = await Promise.all([
      this.catalogBootstrap.diagnostics(),
      this.catalogReadiness.check(),
    ]);
    const { preview, marker, lastError, verifyCode } = diagnostics;
    const stateLabels: Record<string, string> = {
      NOT_APPLIED: '⚪️ не применён',
      HEALTHY: '✅ исправен',
      DRIFTED: '🟠 данные отличаются от release',
      CHECKSUM_CONFLICT: '⛔️ конфликт checksum',
      FAILED: '❌ проверка невозможна',
    };
    const blocking = readiness.issues.filter(
      (issue) => issue.severity === CatalogIssueSeverity.BLOCKING,
    ).length;
    const warnings = readiness.issues.length - blocking;
    const lines = [
      '<b>🧾 Диагностика catalog release</b>',
      '',
      `Release сборки: <code>${escapeHtml(preview.release)}</code> · <code>${escapeHtml(preview.checksumPrefix)}</code>`,
      `Состояние: ${stateLabels[preview.state] ?? escapeHtml(preview.state)}`,
      marker === null
        ? 'Marker: отсутствует'
        : `Marker: <code>${escapeHtml(marker.release ?? '?')}</code> · <code>${escapeHtml(marker.checksumPrefix ?? '?')}</code>${marker.repairedAt === null ? '' : ` · восстановлен ${escapeHtml(marker.repairedAt)}`}${marker.appliedAt === null ? '' : ` · применён ${escapeHtml(marker.appliedAt)}`}`,
      `Verify: <code>${escapeHtml(verifyCode)}</code>`,
      `Опубликованный прайс: ${preview.publishedVersion === null ? 'нет' : `v${preview.publishedVersion}`}`,
      `Черновик прайса: ${preview.draftVersion === null ? 'нет' : `v${preview.draftVersion}`}`,
      `Readiness: ${readiness.ready ? '✅ готов' : '❌ не готов'} · блокирующих ${blocking} · предупреждений ${warnings}`,
      lastError === null
        ? 'Последняя ошибка release: нет'
        : `Последняя ошибка release: <code>${escapeHtml(lastError.code)}</code> (${escapeHtml(lastError.operation)}, ${escapeHtml(lastError.at)})`,
      ...(preview.changes.length === 0
        ? []
        : [
            '',
            '<b>Отличия от release</b>',
            ...preview.changes
              .slice(0, 10)
              .map((change) => `• <code>${escapeHtml(change.code)}</code>`),
            ...(preview.changes.length > 10
              ? [`• …ещё ${preview.changes.length - 10}`]
              : []),
          ]),
    ];
    const canRepair =
      preview.state === 'NOT_APPLIED' || preview.state === 'DRIFTED';
    return this.screen(
      update,
      lines.join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '✔️ Выполнить verify',
              callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_DIAGNOSTICS,
            },
          ],
          ...(canRepair
            ? [
                [
                  {
                    text: `🛠 Предпросмотр ${preview.state === 'NOT_APPLIED' ? 'применения' : 'восстановления'}`,
                    callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_PREVIEW,
                  },
                ],
              ]
            : []),
        ],
        BOT_CALLBACKS.ADMIN_CATALOG_READINESS,
      ),
    );
  }

  private async showCatalogReleasePreview(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.catalogBootstrap === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const preview = await this.catalogBootstrap.preview();
    if (preview.state === 'CHECKSUM_CONFLICT') {
      throw new ConflictException('CATALOG_RELEASE_CHECKSUM_CONFLICT');
    }
    if (preview.state === 'FAILED') {
      throw new ConflictException('CATALOG_RELEASE_INSPECTION_FAILED');
    }
    if (preview.state === 'HEALTHY') {
      return this.screen(
        update,
        [
          '<b>✅ Catalog release исправен</b>',
          '',
          `Release: <code>${escapeHtml(preview.release)}</code>`,
          `Checksum: <code>${escapeHtml(preview.checksumPrefix)}</code>`,
          `Опубликованный прайс: ${preview.publishedVersion === null ? 'нет' : `v${preview.publishedVersion}`}`,
          'Изменения не требуются.',
        ].join('\n'),
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_CATALOG_READINESS),
      );
    }
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
      step: 'catalogReleaseConfirmation',
      release: preview.release,
      checksumPrefix: preview.checksumPrefix,
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    const changeLines = preview.changes
      .slice(0, 12)
      .map((change) => `• ${escapeHtml(change.summary)}`);
    return this.screen(
      update,
      [
        `<b>🛠 ${preview.state === 'NOT_APPLIED' ? 'Применить' : 'Восстановить'} catalog release</b>`,
        '',
        `Release: <code>${escapeHtml(preview.release)}</code>`,
        `Checksum: <code>${escapeHtml(preview.checksumPrefix)}</code>`,
        '',
        '<b>Безопасный diff</b>',
        ...changeLines,
        ...(preview.changes.length > changeLines.length
          ? [`• …ещё ${preview.changes.length - changeLines.length}`]
          : []),
        '',
        `${CATALOG_BOOTSTRAP_MANIFEST.media.map(({ displayName, priceKgs }) => `${displayName} — ${priceKgs === '0' ? 'без доплаты' : `+${priceKgs} сом`}`).join('; ')}; Синяя ручка — без доплаты.`,
        `Минимальный заказ — ${CATALOG_BOOTSTRAP_MANIFEST.minimumOrderKgs} сом.`,
        `Черновик прайса: ${preview.draftVersion === null ? 'нет' : preview.retiresDraft ? `v${preview.draftVersion} будет заменён release; его снимок сохранится в журнале аудита` : `v${preview.draftVersion} не затрагивается`}.`,
        'Исторические заказы, расчёты и счета не изменятся.',
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '✅ Применить',
              callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_CONFIRM,
            },
          ],
          [
            {
              text: '✖️ Отмена',
              callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_CANCEL,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_CATALOG_READINESS,
      ),
    );
  }

  private async applyCatalogRelease(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      this.catalogBootstrap === undefined ||
      this.catalogReadiness === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
      flow?.step !== 'catalogReleaseConfirmation' ||
      typeof flow.expiresAt !== 'string' ||
      new Date(flow.expiresAt).getTime() <= Date.now()
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const before = await this.catalogBootstrap.preview();
    if (
      before.release !== flow.release ||
      before.checksumPrefix !== flow.checksumPrefix
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    let result: Awaited<ReturnType<CatalogBootstrapService['repair']>>;
    try {
      result = await this.catalogBootstrap.repair(user);
    } catch (error) {
      const code = await this.catalogBootstrap.recordFailure(
        'telegram-repair',
        error,
      );
      this.logger.warn(
        {
          updateId: update.updateId.toString(),
          actorUserId: user.id,
          release: before.release,
          action: before.state === 'NOT_APPLIED' ? 'apply' : 'repair',
          result: code,
          checksumPrefix: before.checksumPrefix,
        },
        'Catalog release action failed',
      );
      throw error;
    }
    await this.clearFlow(user.id);
    const readiness = await this.catalogReadiness.check();
    this.logger.info(
      {
        updateId: update.updateId.toString(),
        actorUserId: user.id,
        release: before.release,
        action: before.state === 'NOT_APPLIED' ? 'apply' : 'repair',
        result: result.changed ? 'changed' : 'noop',
        pricingVersion: result.pricingVersion,
        checksumPrefix: before.checksumPrefix,
      },
      'Catalog release action completed',
    );
    return this.screen(
      update,
      [
        `<b>✅ Catalog release ${result.changed ? (before.state === 'NOT_APPLIED' ? 'применён' : 'восстановлен') : 'уже был исправен'}</b>`,
        '',
        `Прайс: ${result.pricingVersion === null ? 'без версии' : `v${result.pricingVersion}`}`,
        'A4: активно, без доплаты',
        'A5: активно, без доплаты',
        'Тетрадь 48: +55 сом',
        'Носитель клиента: +10 сом',
        'Синяя ручка: без доплаты',
        `Readiness: ${readiness.ready ? '✅ готов' : '❌ требует проверки'}`,
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '👁 Открыть клиентский каталог',
              callback_data: BOT_CALLBACKS.NEW_ORDER,
            },
          ],
          [
            {
              text: '🔄 Проверить снова',
              callback_data: BOT_CALLBACKS.ADMIN_CATALOG_READINESS,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async handleAdminDynamicCallback(
    update: ParsedBotUpdate,
    user: User,
    callback: string,
  ): Promise<BotResponse | null> {
    if (callback === BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_PREVIEW) {
      return this.showCatalogReleasePreview(update, user);
    }
    if (callback === BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_DIAGNOSTICS) {
      return this.showCatalogReleaseDiagnostics(update);
    }
    if (callback === BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_CONFIRM) {
      return this.applyCatalogRelease(update, user);
    }
    if (callback === BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_CANCEL) {
      await this.clearFlow(user.id);
      return this.showCatalogReadiness(update);
    }
    const readinessPage = /^admin:catalog:readiness:p:(\d{1,4})$/u.exec(
      callback,
    );
    if (readinessPage !== null) {
      return this.showCatalogReadiness(update, Number(readinessPage[1]));
    }
    const repairSystemFont =
      /^admin:catalog:repair-font:(INTER|MONTSERRAT)$/u.exec(callback);
    if (repairSystemFont !== null && this.compilerResources !== undefined) {
      await this.compilerResources.repairSystemAsset(
        user,
        repairSystemFont[1] as 'INTER' | 'MONTSERRAT',
      );
      return this.showCatalogReadiness(update);
    }
    if (callback === BOT_CALLBACKS.ADMIN_TARIFF_CREATE) {
      return this.startTariffWizard(update, user);
    }
    const tariffsPage = /^admin:tariffs:p:(\d{1,4})$/u.exec(callback);
    if (tariffsPage !== null) {
      return this.showAdminTariffs(update, Number(tariffsPage[1]));
    }
    const tariffCard = /^admin:tariff:view:([a-z0-9-]{1,40})$/u.exec(callback);
    if (tariffCard !== null) {
      return this.showAdminTariffCard(update, tariffCard[1] ?? '');
    }
    const tariffToggle = /^admin:tariff:(on|off):([a-z0-9-]{1,40})$/u.exec(
      callback,
    );
    if (tariffToggle !== null && this.catalogAdmin !== undefined) {
      const tariffId = tariffToggle[2] ?? '';
      await this.catalogAdmin.setTariffActive(
        user,
        tariffId,
        tariffToggle[1] === 'on',
      );
      return this.showAdminTariffCard(update, tariffId);
    }
    const tariffVersion =
      /^admin:tariff:version:(BASIC|MEDICAL|DRAFTING)$/u.exec(callback);
    if (tariffVersion !== null) {
      return this.startTariffWizard(
        update,
        user,
        tariffVersion[1] as TariffCode,
      );
    }
    const tariffEdit = /^admin:tariff:edit:([a-z0-9-]{1,40})$/u.exec(callback);
    if (tariffEdit !== null) {
      return this.startTariffEdit(update, user, tariffEdit[1] ?? '');
    }
    if (callback === 'admin:tariff:date:confirm') {
      return this.confirmTariffReschedule(update, user);
    }
    const tariffDate = /^admin:tariff:date:([a-z0-9-]{1,40})$/u.exec(callback);
    if (tariffDate !== null) {
      return this.startTariffReschedule(update, user, tariffDate[1] ?? '');
    }
    const keepTariffField =
      /^admin:tariff:keep:(name|description|price|drawings)$/u.exec(callback);
    if (keepTariffField !== null) {
      return this.keepTariffField(
        update,
        user,
        keepTariffField[1] as 'name' | 'description' | 'price' | 'drawings',
      );
    }
    const tariffCode = /^admin:tariff:code:(BASIC|MEDICAL|DRAFTING)$/u.exec(
      callback,
    );
    if (tariffCode !== null) {
      return this.beginTariffDetails(update, user, tariffCode[1] as TariffCode);
    }
    const drawing = /^admin:tariff:draw:(none|SKETCH|DRAWING)$/u.exec(callback);
    if (drawing !== null) {
      return this.chooseTariffDrawing(update, user, drawing[1] ?? 'none');
    }
    if (callback === 'admin:tariff:confirm') {
      return this.confirmTariffCreation(update, user);
    }
    if (callback === BOT_CALLBACKS.ADMIN_PRICING_TARIFFS) {
      return this.showPricingTariffChoices(update);
    }
    const addTariff = /^admin:pricing:add:([a-z0-9-]{1,40})$/u.exec(callback);
    if (addTariff !== null && this.pricingConfiguration !== undefined) {
      const draft = await this.pricingConfiguration.createDraft(user);
      await this.pricingConfiguration.addTariffVersion(
        user,
        draft.id,
        addTariff[1] ?? '',
      );
      return this.showPricingDraft(update, user);
    }
    const removeTariff =
      /^admin:pricing:remove-tariff:([a-z0-9-]{1,40})$/u.exec(callback);
    if (removeTariff !== null && this.pricingConfiguration !== undefined) {
      const draft = await this.pricingConfiguration.createDraft(user);
      await this.pricingConfiguration.removeTariffVersion(
        user,
        draft.id,
        removeTariff[1] ?? '',
      );
      return this.showPricingDraft(update, user);
    }
    if (callback === BOT_CALLBACKS.ADMIN_PRICING_VALIDITY) {
      const draft = await this.pricingConfiguration?.createDraft(user);
      if (draft === undefined)
        return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        step: 'validity',
        draftId: draft.id,
      });
      return {
        ...this.screen(
          update,
          '<b>⏱ Срок действия расчёта</b>\n\nВведите целое количество минут от 1 до 43200 обычным сообщением. Например, <code>1440</code> — это 24 часа. Значение сохранится только после отправки сообщения.',
          navigationKeyboard([], BOT_CALLBACKS.ADMIN_PRICING_DRAFT),
        ),
        callbackAnswer: 'Теперь отправьте количество минут',
      };
    }
    if (
      callback === 'admin:pricing:urgency' &&
      this.pricingConfiguration !== undefined
    ) {
      const draft = await this.pricingConfiguration.createDraft(user);
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        step: 'urgencyCoefficient',
        draftId: draft.id,
      });
      return this.screen(
        update,
        '<b>⚡ Цена Express</b>\n\nВведите коэффициент не меньше 1, например 1,5. Конкретное значение определяет владелец; Standard всегда равен 1.',
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_PRICING_DRAFT),
      );
    }
    const rounding = /^admin:pricing:round:(HALF_UP|UP):(0|2)$/u.exec(callback);
    if (rounding !== null && this.pricingConfiguration !== undefined) {
      const draft = await this.pricingConfiguration.createDraft(user);
      await this.pricingConfiguration.setRoundingPolicy(
        user,
        draft.id,
        rounding[1] as 'HALF_UP' | 'UP',
        Number(rounding[2]) as 0 | 2,
      );
      const response = await this.showPricingDraft(update, user);
      return { ...response, callbackAnswer: 'Округление сохранено' };
    }
    if (callback === BOT_CALLBACKS.ADMIN_PRICING_PREVIEW) {
      return this.previewPricingFromUi(update, user);
    }
    if (callback === BOT_CALLBACKS.ADMIN_PRICING_PUBLISH) {
      return this.publishPricingFromUi(update, user);
    }
    const pricingRules =
      /^admin:pricing:rules:(drawing|tool|media|handwriting|handwritingSetup)$/u.exec(
        callback,
      );
    if (pricingRules !== null) {
      return this.showPricingRules(update, pricingRules[1] as PricingRuleKind);
    }
    const drawingRule =
      /^admin:pricing:rule:d:(SKETCH|DRAWING):(SIMPLE|MEDIUM|COMPLEX)$/u.exec(
        callback,
      );
    if (drawingRule !== null) {
      return this.beginPricingRuleInput(
        update,
        user,
        'drawing',
        `${drawingRule[1]}:${drawingRule[2]}`,
      );
    }
    const toolRule = /^admin:pricing:tool:([a-z0-9-]{1,40})$/u.exec(callback);
    if (toolRule !== null) {
      return this.showToolRuleCategories(update, toolRule[1] ?? '');
    }
    const toolCategoryRule =
      /^admin:pricing:rule:t:([a-z0-9-]{1,40}):(MAIN_TEXT|HEADINGS|LABELS|EMPHASIS|DRAWINGS)$/u.exec(
        callback,
      );
    if (toolCategoryRule !== null) {
      return this.beginPricingRuleInput(
        update,
        user,
        'tool',
        `${toolCategoryRule[1]}:${toolCategoryRule[2]}`,
      );
    }
    const entityRule =
      /^admin:pricing:rule:(m|h|s):([A-Za-z0-9_-]{1,40})$/u.exec(callback);
    if (entityRule !== null) {
      const kind: PricingRuleKind =
        entityRule[1] === 'm'
          ? 'media'
          : entityRule[1] === 'h'
            ? 'handwriting'
            : 'handwritingSetup';
      return this.beginPricingRuleInput(
        update,
        user,
        kind,
        entityRule[2] ?? '',
      );
    }
    if (callback === 'admin:pricing:rule:remove') {
      return this.removePricingRule(update, user);
    }
    if (callback === 'admin:catalog:tools') {
      return this.showAdminTools(update);
    }
    if (callback === 'admin:catalog:media') {
      return this.showAdminMedia(update);
    }
    if (callback === 'admin:catalog:handwriting') {
      return this.showAdminHandwritings(update);
    }
    const catalogPage =
      /^admin:catalog:(tools|media|handwriting):p:(\d{1,4})$/u.exec(callback);
    if (catalogPage !== null) {
      const page = Number(catalogPage[2]);
      if (catalogPage[1] === 'tools') return this.showAdminTools(update, page);
      if (catalogPage[1] === 'media') return this.showAdminMedia(update, page);
      return this.showAdminHandwritings(update, page);
    }
    const catalogCreate =
      /^admin:catalog:create:(tool|media|handwriting)$/u.exec(callback);
    if (catalogCreate !== null) {
      return this.startCatalogCreate(
        update,
        user,
        catalogCreate[1] as 'tool' | 'media' | 'handwriting',
      );
    }
    const catalogEdit =
      /^admin:catalog:edit:(tool|media):([a-z0-9-]{1,40})$/u.exec(callback);
    if (catalogEdit !== null) {
      return this.startCatalogEdit(
        update,
        user,
        catalogEdit[1] as 'tool' | 'media',
        catalogEdit[2] ?? '',
      );
    }
    const catalogEditKeep =
      /^admin:catalog:edit:keep:(tool|media):(name|type|color|kind|price)$/u.exec(
        callback,
      );
    if (catalogEditKeep !== null) {
      return this.keepCatalogEditValue(
        update,
        user,
        catalogEditKeep[1] as 'tool' | 'media',
        catalogEditKeep[2] as 'name' | 'type' | 'color' | 'kind' | 'price',
      );
    }
    const toolType = /^admin:catalog:create:tool:type:(PEN|PENCIL)$/u.exec(
      callback,
    );
    if (toolType !== null) {
      const session = await this.getSession(user.id);
      const flow = this.record(session?.flowData);
      if (
        session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
        flow?.step !== 'catalogToolType'
      ) {
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
      }
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: 'catalogToolColor',
        type: toolType[1],
      });
      return this.screen(
        update,
        flow.mode === 'edit'
          ? `<b>Изменить инструмент · цвет</b>\n\nТекущее значение: ${escapeHtml(String(flow.color))}.\n\nВведите новое значение или оставьте текущее.`
          : '<b>Новый инструмент · цвет</b>\n\nВведите понятное название цвета, например «Синий».',
        navigationKeyboard(
          flow.mode === 'edit'
            ? [
                [
                  {
                    text: 'Оставить без изменений',
                    callback_data: 'admin:catalog:edit:keep:tool:color',
                  },
                ],
              ]
            : [],
          flow.mode === 'edit' && typeof flow.itemId === 'string'
            ? `admin:catalog:tool:${flow.itemId}`
            : 'admin:catalog:tools',
        ),
      );
    }
    const toolPricingMode =
      /^admin:catalog:create:tool:price:(same|separate|free)$/u.exec(callback);
    if (toolPricingMode !== null) {
      const session = await this.getSession(user.id);
      const flow = this.record(session?.flowData);
      if (
        session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
        flow?.step !== 'catalogToolPricingMode'
      ) {
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
      }
      if (toolPricingMode[1] === 'free') {
        const next = {
          ...flow,
          step: 'catalogToolPreview',
          charges: Object.fromEntries(
            SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) => [
              category,
              '0',
            ]),
          ),
        };
        await this.setAdminFlow(
          user.id,
          BotSessionState.ADMIN_PRICING_INPUT,
          next,
        );
        return this.showCatalogCreatePreview(update, user, 'tool', next);
      }
      const separate = toolPricingMode[1] === 'separate';
      const next = {
        ...flow,
        step: separate ? 'catalogToolPriceSeparate' : 'catalogToolPriceAll',
        ...(separate ? { categoryIndex: 0, charges: {} } : {}),
      };
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_PRICING_INPUT,
        next,
      );
      const firstCategory =
        SUPPORTED_TOOL_PRICING_CATEGORIES[0] ?? ContentCategory.MAIN_TEXT;
      return this.screen(
        update,
        separate
          ? `<b>💰 ${TOOL_CATEGORY_LABELS[firstCategory]}</b>\n\nВведите доплату за эту категорию. 0 означает «Без доплаты».`
          : `<b>💰 Доплата за «${escapeHtml(String(flow.displayName))}»</b>\n\nВведите одну сумму для каждой поддерживаемой категории текста. Например: 0, 5 или 12,50.`,
        navigationKeyboard([], 'admin:catalog:tools'),
      );
    }
    const mediaKind =
      /^admin:catalog:create:media:kind:(SEPARATE_SHEETS|CLIENT_NOTEBOOK)$/u.exec(
        callback,
      );
    if (mediaKind !== null) {
      const session = await this.getSession(user.id);
      const flow = this.record(session?.flowData);
      if (
        session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
        flow?.step !== 'catalogMediaKind' ||
        typeof flow.code !== 'string' ||
        typeof flow.displayName !== 'string' ||
        this.catalogAdmin === undefined
      ) {
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
      }
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
        ...flow,
        step: 'catalogMediaPrice',
        kind: mediaKind[1],
        requiresMeeting: mediaKind[1] === OrderMediaType.CLIENT_NOTEBOOK,
      });
      return this.screen(
        update,
        `<b>💰 Доплата за «${escapeHtml(flow.displayName)}»</b>\n\n${flow.mode === 'edit' ? `Текущее значение: ${surchargeLabel(String(flow.priceKgs))}.\n\n` : ''}Укажите фиксированную доплату один раз за заказ. 0 означает осознанное «Без доплаты». Примеры: 0, 20 или 12,50.`,
        navigationKeyboard(
          flow.mode === 'edit'
            ? [
                [
                  {
                    text: 'Оставить без изменений',
                    callback_data: 'admin:catalog:edit:keep:media:price',
                  },
                ],
              ]
            : [],
          flow.mode === 'edit' && typeof flow.itemId === 'string'
            ? `admin:catalog:media:${flow.itemId}`
            : 'admin:catalog:media',
        ),
      );
    }
    const catalogCreateConfirm =
      /^admin:catalog:create:confirm:(tool|media)(:draft)?$/u.exec(callback);
    if (catalogCreateConfirm !== null) {
      return this.completeCatalogCreation(
        update,
        user,
        catalogCreateConfirm[1] as 'tool' | 'media',
        catalogCreateConfirm[2] === undefined ? 'PUBLISH' : 'DRAFT',
      );
    }
    const catalogCreateCancel =
      /^admin:catalog:create:cancel:(tool|media)$/u.exec(callback);
    if (catalogCreateCancel !== null) {
      await this.clearFlow(user.id);
      return this.screen(
        update,
        '<b>✖️ Создание отменено</b>\n\nНичего не сохранено. Черновик прайса не изменён.',
        navigationKeyboard(
          [],
          `admin:catalog:${catalogCreateCancel[1] === 'tool' ? 'tools' : 'media'}`,
        ),
      );
    }
    const catalogCard =
      /^admin:catalog:(tool|media|handwriting):([a-z0-9-]{1,40})$/u.exec(
        callback,
      );
    if (catalogCard !== null) {
      return this.showAdminCatalogCard(
        update,
        catalogCard[1] as 'tool' | 'media' | 'handwriting',
        catalogCard[2] ?? '',
      );
    }
    const mediaKindChange = /^admin:media:k:(s|n):([a-z0-9-]{1,40})$/u.exec(
      callback,
    );
    if (mediaKindChange !== null && this.catalogAdmin !== undefined) {
      await this.catalogAdmin.setMediaTypeKind(
        user,
        mediaKindChange[2] ?? '',
        mediaKindChange[1] === 'n'
          ? OrderMediaType.CLIENT_NOTEBOOK
          : OrderMediaType.SEPARATE_SHEETS,
      );
      void this.catalogReadiness?.reconcile().catch(() => undefined);
      return this.showAdminCatalogCard(
        update,
        'media',
        mediaKindChange[2] ?? '',
      );
    }
    const handwritingTechnical =
      /^admin:catalog:handwriting:tech:([a-z0-9-]{1,40})$/u.exec(callback);
    if (handwritingTechnical !== null) {
      return this.showHandwritingTechnicalDetails(
        update,
        handwritingTechnical[1] ?? '',
      );
    }
    const catalogToggle =
      /^admin:catalog:(tool|media):(on|off|off-confirm):([a-z0-9-]{1,40})$/u.exec(
        callback,
      );
    if (catalogToggle !== null && this.catalogAdmin !== undefined) {
      if (catalogToggle[2] === 'off') {
        const kind = catalogToggle[1] as 'tool' | 'media';
        const id = catalogToggle[3] ?? '';
        const snapshot = await this.catalogQuery?.getPricingRulesSnapshot();
        const publishedRules = this.record(snapshot?.published?.rules);
        const hasPublishedRule =
          kind === 'tool'
            ? this.toolPricingSummary(publishedRules, id) !== 'не настроено'
            : this.mediaPricingSummary(publishedRules, id) !== 'не настроено';
        const selections =
          kind === 'tool'
            ? await this.prisma.orderToolSelection.count({
                where: {
                  toolId: id,
                  order: {
                    status: {
                      notIn: ['COMPLETED', 'EXPIRED', 'CANCELLED'],
                    },
                  },
                },
              })
            : await this.prisma.order.count({
                where: {
                  mediaTypeId: id,
                  status: { notIn: ['COMPLETED', 'EXPIRED', 'CANCELLED'] },
                },
              });
        return this.screen(
          update,
          [
            '<b>⚠️ Подтвердите деактивацию</b>',
            '',
            `Опубликованное правило: ${hasPublishedRule ? 'есть и останется висячим' : 'нет'}`,
            `Незавершённые заказы с выбором: ${selections}`,
            '',
            'Новые заказы перестанут видеть позицию. Старые заказы и их финансовые snapshots сохранятся. Новая публикация будет заблокирована, пока правило ссылается на неактивную позицию.',
          ].join('\n'),
          navigationKeyboard(
            [
              [
                {
                  text: '⏸ Деактивировать',
                  callback_data: `admin:catalog:${kind}:off-confirm:${id}`,
                },
              ],
              [
                {
                  text: 'Отменить',
                  callback_data: `admin:catalog:${kind}:${id}`,
                },
              ],
            ],
            `admin:catalog:${kind === 'tool' ? 'tools' : 'media'}`,
          ),
        );
      }
      const active = catalogToggle[2] === 'on';
      if (catalogToggle[1] === 'tool') {
        await this.catalogAdmin.setToolActive(
          user,
          catalogToggle[3] ?? '',
          active,
        );
      } else {
        await this.catalogAdmin.setMediaTypeActive(
          user,
          catalogToggle[3] ?? '',
          active,
        );
      }
      return this.showAdminCatalogCard(
        update,
        catalogToggle[1] as 'tool' | 'media',
        catalogToggle[3] ?? '',
      );
    }
    const handwritingStatus =
      /^admin:catalog:handwriting:(DRAFT|ACTIVE|INACTIVE):([a-z0-9-]{1,40})$/u.exec(
        callback,
      );
    if (handwritingStatus !== null && this.catalogAdmin !== undefined) {
      await this.catalogAdmin.setHandwritingStatus(
        user,
        handwritingStatus[2] ?? '',
        handwritingStatus[1] as HandwritingProfileStatus,
      );
      return this.showAdminCatalogCard(
        update,
        'handwriting',
        handwritingStatus[2] ?? '',
      );
    }
    return null;
  }

  private async startTariffWizard(
    update: ParsedBotUpdate,
    user: User,
    code?: TariffCode,
  ): Promise<BotResponse> {
    if (code !== undefined) return this.beginTariffDetails(update, user, code);
    return this.screen(
      update,
      '<b>Новая версия тарифа · шаг 1 из 7</b>\n\nВыберите бизнес-код. Если тариф с таким кодом уже существует, будет создана новая immutable-версия после preview.',
      navigationKeyboard(
        Object.values(TariffCode).map((item) => [
          {
            text: item,
            callback_data: `admin:tariff:code:${item}`,
          },
        ]),
        BOT_CALLBACKS.ADMIN_TARIFFS,
      ),
    );
  }

  private async beginTariffDetails(
    update: ParsedBotUpdate,
    user: User,
    code: TariffCode,
  ): Promise<BotResponse> {
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, {
      step: 'name',
      mode: 'create',
      code,
    } satisfies TariffWizardData);
    return this.screen(
      update,
      `<b>Новая версия тарифа · шаг 2 из 7</b>\n\nКод: ${code}\n\nВведите понятное клиенту название, например «Базовый».`,
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_TARIFFS),
    );
  }

  private async startTariffEdit(
    update: ParsedBotUpdate,
    user: User,
    tariffId: string,
  ): Promise<BotResponse> {
    const tariff = await this.catalogQuery?.getAdminTariff(tariffId);
    const version = tariff?.versions[0];
    if (tariff === null || tariff === undefined || version === undefined) {
      throw new NotFoundException('Tariff version not found');
    }
    const data: TariffWizardData = {
      step: 'name',
      mode: 'edit',
      tariffId: tariff.id,
      baseVersionId: version.id,
      code: tariff.code,
      displayName: version.displayName,
      description: version.description,
      pricePerPageKgs: version.pricePerPageKgs.toString(),
      includedDrawingType: version.includedDrawingType ?? undefined,
      includedDrawingCount: version.includedDrawingCount,
    };
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, data);
    return this.screen(
      update,
      `<b>Изменить тариф · название</b>\n\nТекущее значение: <b>${escapeHtml(version.displayName)}</b>\n\nВведите новое название или оставьте текущее. Историческая версия не изменится: после подтверждения будет создана новая версия.`,
      navigationKeyboard(
        [
          [
            {
              text: '➡️ Далее · оставить как есть',
              callback_data: 'admin:tariff:keep:name',
            },
          ],
        ],
        `admin:tariff:view:${tariff.id}`,
      ),
    );
  }

  private async keepTariffField(
    update: ParsedBotUpdate,
    user: User,
    field: 'name' | 'description' | 'price' | 'drawings',
  ): Promise<BotResponse> {
    const session = await this.requireTariffWizard(user.id, field);
    const data = this.tariffWizardData(session.flowData);
    if (data.mode !== 'edit') {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    if (field === 'name') {
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, {
        ...data,
        step: 'description',
      });
      return this.tariffDescriptionScreen(update, data);
    }
    if (field === 'description') {
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, {
        ...data,
        step: 'price',
      });
      return this.tariffPriceScreen(update, data);
    }
    if (field === 'price') {
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, {
        ...data,
        step: 'drawings',
      });
      return this.tariffDrawingsScreen(update, data);
    }
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, {
      ...data,
      step: 'validFrom',
    });
    return this.tariffValidFromScreen(update, data);
  }

  private async startTariffReschedule(
    update: ParsedBotUpdate,
    user: User,
    versionId: string,
  ): Promise<BotResponse> {
    const version = await this.catalogQuery?.getAdminTariffVersion(versionId);
    if (version === null || version === undefined)
      throw new NotFoundException();
    if (version.validFrom <= new Date()) {
      return this.screen(
        update,
        '<b>📅 Дату этой версии нельзя изменить</b>\n\nВерсия уже действует или относится к истории. Чтобы не менять существующие расчёты задним числом, создайте новую версию с новой датой.',
        navigationKeyboard(
          [
            [
              {
                text: '➕ Создать новую версию',
                callback_data: `admin:tariff:edit:${version.tariffId}`,
              },
            ],
          ],
          `admin:tariff:view:${version.tariffId}`,
        ),
      );
    }
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, {
      step: 'reschedule',
      mode: 'reschedule',
      tariffId: version.tariffId,
      baseVersionId: version.id,
      code: version.tariff.code,
      validFrom: version.validFrom.toISOString(),
    });
    return this.screen(
      update,
      `<b>📅 Сменить дату начала</b>\n\nТекущая дата: ${formatBishkekDate(version.validFrom)}\n\nВведите новую будущую дату в формате <code>ДД.ММ.ГГГГ ЧЧ:ММ</code>. Дата изменится только после проверки использования версии и отдельного подтверждения.`,
      navigationKeyboard([], `admin:tariff:view:${version.tariffId}`),
    );
  }

  private async confirmTariffReschedule(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.catalogAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const session = await this.requireTariffWizard(
      user.id,
      'reschedulePreview',
    );
    const data = this.tariffWizardData(session.flowData);
    if (
      data.mode !== 'reschedule' ||
      data.baseVersionId === undefined ||
      data.tariffId === undefined ||
      data.validFrom === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.catalogAdmin.rescheduleFutureTariffVersion(
      user,
      data.baseVersionId,
      new Date(data.validFrom),
    );
    await this.clearFlow(user.id);
    return this.showAdminTariffCard(update, data.tariffId);
  }

  private tariffDescriptionScreen(
    update: ParsedBotUpdate,
    data: TariffWizardData,
  ): BotResponse {
    return this.screen(
      update,
      `<b>${data.mode === 'edit' ? 'Изменить тариф' : 'Новая версия тарифа · шаг 3 из 7'} · описание</b>\n\n${data.mode === 'edit' ? `Текущее значение: ${escapeHtml(data.description ?? '')}\n\n` : ''}Введите короткое описание: кому подходит тариф и что получает клиент.`,
      navigationKeyboard(
        data.mode === 'edit'
          ? [
              [
                {
                  text: '➡️ Далее · оставить как есть',
                  callback_data: 'admin:tariff:keep:description',
                },
              ],
            ]
          : [],
        BOT_CALLBACKS.ADMIN_TARIFFS,
      ),
    );
  }

  private tariffPriceScreen(
    update: ParsedBotUpdate,
    data: TariffWizardData,
  ): BotResponse {
    return this.screen(
      update,
      `<b>${data.mode === 'edit' ? 'Изменить тариф' : 'Новая версия тарифа · шаг 4 из 7'} · цена</b>\n\n${data.mode === 'edit' ? `Текущее значение: ${formatKgs(data.pricePerPageKgs ?? '')}/страница\n\n` : ''}Введите цену за страницу в сомах: <code>15</code> или <code>15,50</code>.`,
      navigationKeyboard(
        data.mode === 'edit'
          ? [
              [
                {
                  text: '➡️ Далее · оставить как есть',
                  callback_data: 'admin:tariff:keep:price',
                },
              ],
            ]
          : [],
        BOT_CALLBACKS.ADMIN_TARIFFS,
      ),
    );
  }

  private tariffDrawingsScreen(
    update: ParsedBotUpdate,
    data: TariffWizardData,
  ): BotResponse {
    const current =
      data.includedDrawingCount === 0
        ? 'не входят'
        : `${data.includedDrawingCount} · ${data.includedDrawingType}`;
    return this.screen(
      update,
      `<b>${data.mode === 'edit' ? 'Изменить тариф' : 'Новая версия тарифа · шаг 5 из 7'} · чертежи</b>\n\n${data.mode === 'edit' ? `Текущее значение: ${current}\n\n` : ''}Выберите новый состав.`,
      navigationKeyboard(
        [
          ...(data.mode === 'edit'
            ? [
                [
                  {
                    text: '➡️ Далее · оставить как есть',
                    callback_data: 'admin:tariff:keep:drawings',
                  },
                ] as BotInlineButton[],
              ]
            : []),
          [{ text: 'Не входят', callback_data: 'admin:tariff:draw:none' }],
          [{ text: 'Эскизы', callback_data: 'admin:tariff:draw:SKETCH' }],
          [{ text: 'Чертежи', callback_data: 'admin:tariff:draw:DRAWING' }],
        ],
        BOT_CALLBACKS.ADMIN_TARIFFS,
      ),
    );
  }

  private async chooseTariffDrawing(
    update: ParsedBotUpdate,
    user: User,
    value: string,
  ): Promise<BotResponse> {
    const session = await this.requireTariffWizard(user.id, 'drawings');
    const data = this.tariffWizardData(session.flowData);
    if (value === 'none') {
      const next: TariffWizardData = {
        ...data,
        step: 'validFrom',
        includedDrawingCount: 0,
      };
      delete next.includedDrawingType;
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_TARIFF_WIZARD,
        next,
      );
      return this.tariffValidFromScreen(update, next);
    }
    const next: TariffWizardData = {
      ...data,
      step: 'drawingCount',
      includedDrawingType: value as IncludedDrawingType,
    };
    await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, next);
    return this.screen(
      update,
      `<b>${data.mode === 'edit' ? 'Изменить тариф' : 'Новая версия тарифа · шаг 5 из 7'}</b>\n\nВведите целое количество включённых чертежей больше нуля.`,
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_TARIFFS),
    );
  }

  private tariffValidFromScreen(
    update: ParsedBotUpdate,
    data?: TariffWizardData,
  ): BotResponse {
    return this.screen(
      update,
      `<b>${data?.mode === 'edit' ? 'Изменить тариф' : 'Новая версия тарифа · шаг 6 из 7'} · дата начала</b>\n\nВведите будущую дату начала действия по времени Бишкека. Новая версия должна начинаться после последней существующей версии.\nПример: <code>13.11.2026 09:00</code>`,
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_TARIFFS),
    );
  }

  private async showTariffPreview(
    update: ParsedBotUpdate,
    userId: string,
    data: TariffWizardData,
  ): Promise<BotResponse> {
    const validFrom = new Date(data.validFrom ?? '');
    const preview: TariffWizardData = { ...data, step: 'preview' };
    await this.setAdminFlow(
      userId,
      BotSessionState.ADMIN_TARIFF_WIZARD,
      preview,
    );
    const changes: string[] = [];
    if (preview.baseVersionId !== undefined) {
      const base = await this.catalogQuery?.getAdminTariffVersion(
        preview.baseVersionId,
      );
      if (base !== null && base !== undefined) {
        if (base.displayName !== preview.displayName)
          changes.push(
            `Название: ${escapeHtml(base.displayName)} → ${escapeHtml(preview.displayName ?? '')}`,
          );
        if (base.description !== preview.description)
          changes.push('Описание: изменено');
        if (!base.pricePerPageKgs.equals(preview.pricePerPageKgs ?? ''))
          changes.push(
            `Цена: ${formatKgs(base.pricePerPageKgs)} → ${formatKgs(preview.pricePerPageKgs ?? '')}`,
          );
        if (
          base.includedDrawingType !== (preview.includedDrawingType ?? null) ||
          base.includedDrawingCount !== preview.includedDrawingCount
        ) {
          changes.push('Включённые чертежи: изменены');
        }
      }
    }
    if (preview.mode === 'edit' && changes.length === 0) {
      await this.clearFlow(userId);
      return this.screen(
        update,
        '<b>Изменений нет</b>\n\nВсе бизнес-поля совпадают с текущей версией, поэтому пустая новая версия не создана.',
        navigationKeyboard(
          [],
          preview.tariffId === undefined
            ? BOT_CALLBACKS.ADMIN_TARIFFS
            : `admin:tariff:view:${preview.tariffId}`,
        ),
      );
    }
    return this.screen(
      update,
      [
        '<b>Новая версия тарифа · шаг 7 из 7</b>',
        '',
        `Код: ${preview.code}`,
        `Название: ${escapeHtml(preview.displayName ?? '')}`,
        `Описание: ${escapeHtml(preview.description ?? '')}`,
        `Цена: ${formatKgs(preview.pricePerPageKgs ?? '')}/страница`,
        `Чертежи: ${preview.includedDrawingCount === 0 ? 'не входят' : `${preview.includedDrawingCount} · ${preview.includedDrawingType}`}`,
        `Действует с: ${formatBishkekDate(validFrom)}`,
        ...(changes.length === 0
          ? []
          : [
              '',
              '<b>Изменения</b>',
              ...changes.map((change) => `• ${change}`),
            ]),
        '',
        'Проверьте данные. Создание версии не активирует тариф и не публикует прайс.',
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '✅ Создать версию',
              callback_data: 'admin:tariff:confirm',
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_TARIFFS,
      ),
    );
  }

  private async confirmTariffCreation(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.catalogAdmin === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    const session = await this.requireTariffWizard(user.id, 'preview');
    const data = this.tariffWizardData(session.flowData);
    const claimed = await this.prisma.botSession.updateMany({
      where: {
        userId: user.id,
        state: BotSessionState.ADMIN_TARIFF_WIZARD,
        version: session.version,
      },
      data: {
        state: BotSessionState.IDLE,
        flowData: Prisma.JsonNull,
        version: { increment: 1 },
      },
    });
    if (claimed.count !== 1) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    try {
      const version = await this.catalogAdmin.createTariffVersion(user, {
        code: data.code,
        displayName: data.displayName ?? '',
        description: data.description ?? '',
        pricePerPageKgs: data.pricePerPageKgs ?? '',
        includedDrawingType: data.includedDrawingType,
        includedDrawingCount: data.includedDrawingCount ?? 0,
        validFrom: new Date(data.validFrom ?? ''),
      });
      return this.showAdminTariffCard(update, version.tariff.id);
    } catch (error) {
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_TARIFF_WIZARD,
        data,
      );
      throw error;
    }
  }

  private async showPricingTariffChoices(
    update: ParsedBotUpdate,
  ): Promise<BotResponse> {
    const tariffs =
      (await this.catalogQuery?.listPricingTariffVersions()) ?? [];
    return this.screen(
      update,
      tariffs.length === 0
        ? '<b>Добавить тариф в прайс</b>\n\nНет активных действующих версий. Сначала откройте карточку тарифа и активируйте сам тариф.'
        : '<b>Добавить тариф в прайс</b>\n\nЦена берётся из immutable-версии автоматически. ID и сумму вводить не нужно.',
      navigationKeyboard(
        tariffs.map((version) => [
          {
            text: `${version.displayName} · ${formatKgs(version.pricePerPageKgs)}`,
            callback_data: `admin:pricing:add:${version.id}`,
          },
        ]),
        BOT_CALLBACKS.ADMIN_PRICING_DRAFT,
      ),
    );
  }

  private async previewPricingFromUi(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.pricingConfiguration === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    const draft = await this.pricingConfiguration.createDraft(user);
    const preview = await this.pricingConfiguration.preview(draft.id);
    await this.pricingConfiguration.validateDraft(draft.id);
    const sectionLabels: Record<string, string> = {
      quoteValidityMinutes: 'срок действия расчёта',
      tariffPricesByVersion: 'версии тарифов',
      drawingPricesByTypeAndComplexity: 'доплаты за чертежи',
      toolChargesByToolAndCategory: 'доплаты за инструменты',
      mediaPrices: 'доплаты за носители',
      handwritingCoefficients: 'коэффициенты почерка',
      customHandwritingSetupPrices: 'подготовка своего почерка',
      urgencyCoefficients: 'коэффициенты срочности',
      volumeDiscounts: 'скидки за объём',
      firstOrderDiscount: 'скидка на первый заказ',
      minimumOrderKgs: 'минимальная сумма',
      roundingPolicy: 'округление',
      schemaVersion: 'версия схемы',
    };
    await this.setAdminFlow(
      user.id,
      BotSessionState.ADMIN_PRICING_PUBLISH_CONFIRMATION,
      {
        draftId: draft.id,
        checksum: preview.checksum,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      },
    );
    return this.screen(
      update,
      [
        `<b>🔎 Проверка изменений прайса · редакция №${preview.version}</b>`,
        '',
        `Изменения относительно опубликованной версии: ${preview.changed ? 'есть' : 'нет'}.`,
        ...(preview.changedSections.length === 0
          ? []
          : [
              `Изменены разделы: ${preview.changedSections
                .map((section) => sectionLabels[section] ?? section)
                .join(', ')}.`,
            ]),
        'Все обязательные поля заполнены, ссылки на каталог и immutable-цены проверены.',
        '',
        'Публикация целиком заменит текущий прайс для новых расчётов. Проверка действует 10 минут; если данные изменятся, бот попросит проверить их заново.',
      ].join('\n'),
      navigationKeyboard(
        [
          [
            {
              text: '🚀 Опубликовать прайс',
              callback_data: BOT_CALLBACKS.ADMIN_PRICING_PUBLISH,
            },
          ],
          [
            {
              text: '🔄 Проверить заново',
              callback_data: BOT_CALLBACKS.ADMIN_PRICING_PREVIEW,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_PRICING_DRAFT,
      ),
    );
  }

  private async publishPricingFromUi(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.pricingConfiguration === undefined)
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_PRICING_PUBLISH_CONFIRMATION ||
      typeof flow?.draftId !== 'string' ||
      typeof flow.checksum !== 'string' ||
      typeof flow.expiresAt !== 'string' ||
      new Date(flow.expiresAt).getTime() <= Date.now()
    ) {
      throw new ConflictException('Pricing confirmation expired');
    }
    const published = await this.pricingConfiguration.publish(
      user,
      flow.draftId,
      flow.checksum,
    );
    void this.catalogReadiness?.reconcile().catch(() => undefined);
    await this.clearFlow(user.id);
    return this.screen(
      update,
      `<b>✅ Прайс опубликован</b>\n\nКлиентам доступна редакция №${published.version}. Предыдущая редакция сохранена для истории старых расчётов.`,
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_PRICING),
    );
  }

  private async showProductionQueue(
    update: ParsedBotUpdate,
    user: User,
    notice?: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionQueue === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [jobs, attention, paidWithoutJob, cleared, clearable] =
      await Promise.all([
        this.productionQueue.list(),
        this.productionQueue.listAttention(),
        this.productionQueue.listPaidWithoutJob(),
        this.productionQueue.listCleared(),
        this.productionApplication?.listClearable(new Date()) ?? [],
      ]);
    // Jobs being printed are not in the queue list but can be cleared too.
    const clearRows: BotInlineKeyboard['inline_keyboard'] = [
      ...(clearable.length === 0
        ? []
        : [
            [
              {
                text: `🧹 Очистить производство (${clearable.length})`,
                callback_data: 'p:x',
              },
            ],
          ]),
      ...(cleared.length === 0
        ? []
        : [
            [
              {
                text: `🗃 Снятые задания (${cleared.length})`,
                callback_data: 'p:xl',
              },
            ],
          ]),
    ];
    const header = notice === undefined ? [] : [notice, ''];
    if (
      jobs.length === 0 &&
      attention.length === 0 &&
      paidWithoutJob.length === 0
    ) {
      return this.screen(
        update,
        [...header, '<b>🏭 Производство</b>', '', 'Очередь пуста.'].join('\n'),
        navigationKeyboard(clearRows, BOT_CALLBACKS.ADMIN_OPEN),
      );
    }
    const lines: string[] = [...header, '<b>🏭 Производство</b>'];
    const rows: BotInlineKeyboard['inline_keyboard'] = [];

    if (jobs.length > 0) {
      lines.push('', '<b>Очередь</b>');
      for (const job of jobs.slice(0, 20)) {
        const deadline =
          job.requestedDeadline?.toISOString().replace('T', ' ').slice(0, 16) ??
          'без срока';
        const slack =
          job.slackSeconds === null
            ? 'n/a'
            : `${Math.floor(job.slackSeconds / 60)} мин`;
        const warning = job.failureCode === null ? '' : ' ⚠️';
        lines.push(
          `${job.position}. ${escapeHtml(job.orderPublicId)} · ${job.status}${warning} · ${job.serviceClass} · срок ${deadline} · slack ${slack}`,
        );
        rows.push([
          {
            text: `${job.position}. ${job.orderPublicId} · ${job.status}${warning}`,
            callback_data: `p:v:${job.id}`,
          },
        ]);
      }
    }

    if (attention.length > 0) {
      lines.push('', '<b>⚠️ Требуют внимания</b>');
      for (const job of attention) {
        const hint = describeProductionFailure(job.failureCode);
        lines.push(
          `• ${escapeHtml(job.orderPublicId)} · ${job.status} · <code>${escapeHtml(job.failureCode ?? 'UNKNOWN')}</code>${hint === null ? '' : `\n  ${escapeHtml(hint)}`}`,
        );
        rows.push([
          {
            text: `⚠️ ${job.orderPublicId} · ${job.failureCode ?? job.status}`,
            callback_data: `p:v:${job.id}`,
          },
        ]);
      }
    }

    if (paidWithoutJob.length > 0) {
      lines.push('', '<b>⏳ Оплачены, но не в производстве</b>');
      for (const order of paidWithoutJob) {
        const waitingForFont =
          order.status === 'WAITING_FOR_HANDWRITING' ||
          order.productionHoldReason === 'HANDWRITING_NOT_READY';
        const reason = waitingForFont
          ? 'ждёт проверки шрифта'
          : order.paymentHold
            ? 'удержание оплаты'
            : 'задание не создано';
        lines.push(`• ${escapeHtml(order.publicId)} · ${reason}`);
        if (!waitingForFont && !order.paymentHold) {
          rows.push([
            {
              text: `▶️ Поставить в производство · ${order.publicId}`,
              callback_data: `p:q:${order.id}`,
            },
          ]);
        }
      }
    }

    lines.push(
      '',
      'NC доступен только после VERIFIED hardware profile и server-side validation.',
    );
    rows.push(
      [{ text: '🔄 Обновить', callback_data: BOT_CALLBACKS.ADMIN_PRODUCTION }],
      ...clearRows,
    );
    return this.screen(
      update,
      lines.join('\n'),
      navigationKeyboard(rows, BOT_CALLBACKS.ADMIN_OPEN),
    );
  }

  private async forceClearProductionFromUi(
    update: ParsedBotUpdate,
    user: User,
    shownAt: string | null,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionApplication === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    if (shownAt === null) {
      const now = new Date();
      const jobs = await this.productionApplication.listClearable(now);
      if (jobs.length === 0) return this.showProductionQueue(update, user);
      const counts = new Map<string, number>();
      for (const { status } of jobs) {
        counts.set(status, (counts.get(status) ?? 0) + 1);
      }
      return this.screen(
        update,
        [
          '<b>🧹 Очистить производство принудительно?</b>',
          '',
          `Будет снято заданий: <b>${jobs.length}</b>`,
          ...[...counts].map(
            ([status, count]) =>
              `• ${escapeHtml(ADMIN_PRODUCTION_STATUS[status] ?? status)}: ${count}`,
          ),
          '',
          'Снимаются все задания, включая те, что в работе. Заказы, оплаты и NC-файлы не удаляются, клиенты уведомлений не получают.',
          'Вернуть задание можно через «🗃 Снятые задания».',
          '',
          '⚠️ Если плоттер сейчас печатает, останови его вручную — очистка не останавливает станок.',
        ].join('\n'),
        navigationKeyboard(
          [
            [
              {
                text: `🧹 Да, снять все (${jobs.length})`,
                callback_data: `p:x:${now.getTime().toString(36)}`,
              },
            ],
          ],
          BOT_CALLBACKS.ADMIN_PRODUCTION,
        ),
      );
    }
    const before = new Date(Number.parseInt(shownAt, 36));
    if (Number.isNaN(before.getTime())) {
      return this.reply(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const result = await this.productionApplication.forceClear(user, before);
    return this.showProductionQueue(
      update,
      user,
      [
        `<b>🧹 Снято заданий: ${result.cleared}</b>`,
        ...(result.plotting.length === 0
          ? []
          : [
              `⚠️ Плоттер выполняет, не сняты: ${result.plotting.slice(0, 20).map(escapeHtml).join(', ')}. Останови печать на станке и заверши её в панели плоттера.`,
            ]),
        ...(result.changed.length === 0
          ? []
          : [
              `⚠️ Изменились во время очистки: ${result.changed.slice(0, 20).map(escapeHtml).join(', ')}. Повтори очистку.`,
            ]),
      ].join('\n'),
    );
  }

  private async showClearedProduction(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionQueue === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const jobs = await this.productionQueue.listCleared();
    return this.screen(
      update,
      [
        '<b>🗃 Снятые задания</b>',
        '',
        jobs.length === 0
          ? 'Снятых заданий нет.'
          : 'Оплаченные заказы, снятые с производства. Нажми, чтобы вернуть задание в очередь.',
      ].join('\n'),
      navigationKeyboard(
        jobs.map((job) => [
          {
            text: `♻️ Вернуть · ${job.orderPublicId}`,
            callback_data: `p:xr:${job.id}`,
          },
        ]),
        BOT_CALLBACKS.ADMIN_PRODUCTION,
      ),
    );
  }

  private async restoreProductionFromUi(
    update: ParsedBotUpdate,
    user: User,
    jobId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionApplication === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    await this.productionApplication.restoreCleared(user, jobId);
    return this.showProductionJob(
      update,
      user,
      jobId,
      '<b>♻️ Задание возвращено в производство</b>',
    );
  }

  private async enqueuePaidOrderFromUi(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionApplication === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    try {
      const job =
        await this.productionApplication.ensureInitialForPaidOrder(orderId);
      return this.showProductionJob(
        update,
        user,
        job.id,
        '<b>✅ Заказ поставлен в производство</b>\nКомпиляция запустится автоматически.',
      );
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      const code = productionErrorCode(error);
      const detail = productionErrorDetail(error);
      const hint = describeProductionFailure(code);
      this.logger.warn(
        { errorCode: 'PRODUCTION_ENQUEUE_FAILED', failureCode: code },
        'Paid order could not be queued for production',
      );
      return this.showProductionQueue(
        update,
        user,
        `<b>⚠️ Не удалось поставить заказ в производство</b>\nКод: <code>${escapeHtml(code)}</code>${detail === null ? '' : `\n${escapeHtml(detail)}`}${hint === null ? '' : `\n${escapeHtml(hint)}`}`,
      );
    }
  }

  private async showProductionJob(
    update: ParsedBotUpdate,
    user: User,
    jobId: string,
    notice?: string,
  ): Promise<BotResponse> {
    if (!(await this.adminGuard.canActivate(user.telegramId))) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const job = await this.prisma.productionJob.findUnique({
      where: { id: jobId },
      include: {
        order: {
          select: {
            publicId: true,
            mediaType: true,
            writingStyle: true,
            selectedMediaType: { select: { code: true, metadata: true } },
          },
        },
        artifacts: {
          orderBy: [
            { kind: 'asc' },
            { pageNumber: 'asc' },
            { storageKey: 'asc' },
          ],
        },
        runs: {
          orderBy: { attemptNumber: 'desc' },
          take: 1,
          include: { operations: { orderBy: { sequenceNumber: 'asc' } } },
        },
        _count: { select: { runs: true } },
      },
    });
    if (job === null) throw new NotFoundException('Production job not found');
    const mediaCode =
      job.order.selectedMediaType?.code ?? job.order.mediaType ?? '—';
    const mediaFormat = mediaFormatOf(
      job.order.selectedMediaType?.metadata ?? null,
    );
    const [compilation, profileRecords] = await Promise.all([
      this.prisma.compilation.findFirst({
        where: { orderId: job.orderId },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.plotterProfile.findMany({
        where: { status: 'VERIFIED' },
        orderBy: [{ plotterCode: 'asc' }, { version: 'desc' }],
        take: 8,
      }),
    ]);
    const profiles = profileRecords.map((profile) => {
      let configuration: PlotterProfileConfiguration | null = null;
      try {
        configuration = parsePlotterProfileConfiguration(profile.configuration);
      } catch {
        configuration = null;
      }
      return {
        profile,
        configuration,
        supportsMedia:
          configuration === null
            ? false
            : findMediaPlacement(
                configuration.supportedMediaPlacements,
                mediaCode,
                mediaFormat,
                true,
              ) !== undefined,
      };
    });
    const ncArtifacts = job.artifacts.filter(
      (artifact) => artifact.kind === 'NC',
    );
    const manifest = job.artifacts.find(
      (artifact) => artifact.kind === 'MANIFEST',
    );
    const tools =
      ncArtifacts.length === 0
        ? []
        : await this.prisma.tool.findMany({
            where: {
              id: {
                in: [
                  ...new Set(
                    ncArtifacts.flatMap((artifact) =>
                      artifact.toolId === null ? [] : [artifact.toolId],
                    ),
                  ),
                ],
              },
            },
            select: { id: true, code: true },
          });
    const toolCodes = new Map(tools.map((tool) => [tool.id, tool.code]));

    const rows: BotInlineKeyboard['inline_keyboard'] = [];
    const diagnostics: string[] = [];
    const compilationActive =
      compilation !== null &&
      (compilation.status === 'QUEUED' || compilation.status === 'RUNNING');
    if (compilationActive) {
      // A new compilation cannot start while this one is active, so no
      // button: one interrupted by a redeploy resumes on its own.
      diagnostics.push(
        compilation.status === 'RUNNING'
          ? '⏳ Компиляция идёт. Если сервер перезапускался, она продолжится сама в течение пары минут — нажмите «Обновить».'
          : '⏳ Компиляция в очереди и скоро начнётся — нажмите «Обновить».',
      );
    } else if (compilation === null || compilation.status !== 'COMPLETED') {
      if (job.failureCode !== null && job.status === 'QUEUED') {
        diagnostics.push(
          `⛔ Автокомпиляция не запущена: <code>${escapeHtml(job.failureCode)}</code>${job.failureReason === null ? '' : `\n${escapeHtml(job.failureReason)}`}`,
        );
      }
      rows.push([
        {
          text: compilation === null ? 'Скомпилировать' : 'Обновить компиляцию',
          callback_data: `p:c:${job.id}`,
        },
      ]);
    } else if (
      ncArtifacts.length === 0 &&
      (job.status === 'QUEUED' || job.status === 'COMPILING')
    ) {
      if (profiles.length === 0) {
        diagnostics.push(
          '⛔ Нет проверенного профиля плоттера — NC создать нельзя',
        );
        rows.push([
          {
            text: '🖨 Профиль плоттера',
            callback_data: BOT_CALLBACKS.ADMIN_PLOTTER,
          },
        ]);
      }
      for (const { profile, supportsMedia } of profiles) {
        if (!supportsMedia) {
          diagnostics.push(
            `⛔ Профиль <code>${escapeHtml(profile.plotterCode)} v${profile.version}</code> не поддерживает носитель <code>${escapeHtml(mediaCode)}</code>`,
          );
          continue;
        }
        rows.push([
          {
            text: `Создать NC · ${profile.plotterCode} v${profile.version}`,
            callback_data: `p:n:${job.id}:${profile.id}`,
          },
        ]);
      }
    }
    if (job.status === 'FAILED') {
      const hint = describeProductionFailure(job.failureCode);
      diagnostics.push(
        `❌ Ошибка: <code>${escapeHtml(job.failureCode ?? 'UNKNOWN')}</code>${job.failureReason === null ? '' : `\n${escapeHtml(job.failureReason)}`}${hint === null ? '' : `\n💡 ${escapeHtml(hint)}`}`,
      );
      if (job._count.runs === 0 && job.artifacts.length === 0) {
        rows.push([
          {
            text: '🔁 Повторить генерацию',
            callback_data: `p:r:${job.id}`,
          },
        ]);
      }
    }
    for (const artifact of ncArtifacts.slice(0, 40)) {
      const tool =
        artifact.toolId === null
          ? 'tool'
          : (toolCodes.get(artifact.toolId) ?? 'tool').toLowerCase();
      rows.push([
        {
          text: `⬇️ Страница ${artifact.pageNumber ?? '—'} · ${tool}.nc`,
          callback_data: `p:d:${artifact.id}`,
        },
      ]);
    }
    if (manifest !== undefined) {
      rows.push([
        { text: '⬇️ manifest.json', callback_data: `p:d:${manifest.id}` },
      ]);
    }
    // Order of steps: «▶️ В работу» → «✅ Готово» → delivery. «Готово» is
    // offered only once the job is in work.
    if (job.status === 'READY_TO_PRINT') {
      rows.push([
        {
          text: '▶️ В работу',
          callback_data: `p:s:${job.id}`,
        },
      ]);
    }
    if (job.status === 'PRINTING' && job.runs[0] !== undefined) {
      rows.push([
        {
          text: '✅ Готово',
          callback_data: `p:k:${job.id}:${job.version}`,
        },
      ]);
    }
    rows.push([{ text: '🔄 Обновить', callback_data: `p:v:${job.id}` }]);
    const axisProfile =
      profiles.find(({ profile }) => profile.id === job.plotterProfileId) ??
      profiles.find(({ supportsMedia }) => supportsMedia);
    return this.screen(
      update,
      [
        ...(notice === undefined ? [] : [notice, '']),
        '<b>🏭 Производственное задание</b>',
        '',
        `Заказ: <code>${escapeHtml(job.order.publicId)}</code>`,
        `Статус: ${escapeHtml(job.status)}`,
        `Класс: ${escapeHtml(job.serviceClass)}`,
        `Носитель: <code>${escapeHtml(mediaCode)}</code> · принят: ${job.mediaAvailable ? 'да' : 'нет'}`,
        ...(job.order.writingStyle === 'CURSIVE'
          ? ['Стиль письма: ✍️ пропись']
          : []),
        `Компиляция: ${compilation === null ? 'не создана' : escapeHtml(compilation.status)}`,
        ...(job.plotterProfileVersion === null
          ? []
          : [`Профиль NC: v${job.plotterProfileVersion}`]),
        ...(axisProfile?.configuration == null
          ? []
          : [
              escapeHtml(
                describeAxisConvention(
                  axisProfile.configuration.axisDirections,
                ),
              ),
            ]),
        ...describeSheetMargins(
          documentMarginsFromSnapshot(compilation?.inputSnapshot),
          (axisProfile?.configuration === null ||
          axisProfile?.configuration === undefined
            ? undefined
            : findMediaPlacement(
                axisProfile.configuration.supportedMediaPlacements,
                mediaCode,
                mediaFormat,
                true,
              )) ?? null,
          axisProfile?.configuration?.workspace ?? null,
          axisProfile?.configuration?.axisDirections,
        ).map(escapeHtml),
        ...(ncArtifacts.length === 0
          ? []
          : [`NC-файлов: ${ncArtifacts.length}`]),
        ...(diagnostics.length === 0 ? [] : ['', ...diagnostics]),
        '',
        'Запуск остаётся ручным и требует подтверждения контрольного списка.',
      ].join('\n'),
      navigationKeyboard(rows, BOT_CALLBACKS.ADMIN_PRODUCTION),
    );
  }

  private async compileProductionFromUi(
    update: ParsedBotUpdate,
    user: User,
    jobId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.compilations === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const job = await this.prisma.productionJob.findUnique({
      where: { id: jobId },
      select: { orderId: true },
    });
    if (job === null) throw new NotFoundException('Production job not found');
    // An old screen can still show the button while a compilation is active;
    // starting another would only hit compilations_one_active_per_order.
    const active = await this.prisma.compilation.findFirst({
      where: { orderId: job.orderId, status: { in: ['QUEUED', 'RUNNING'] } },
      select: { id: true },
    });
    if (active === null) {
      await this.compilations.startCompilation(
        user,
        job.orderId,
        `tg:${update.updateId.toString()}:production-compile:${jobId}`,
      );
    }
    return this.showProductionJob(update, user, jobId);
  }

  private async generateProductionFromUi(
    update: ParsedBotUpdate,
    user: User,
    jobId: string,
    profileId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionCompiler === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const job = await this.prisma.productionJob.findUnique({
      where: { id: jobId },
      select: { orderId: true },
    });
    if (job === null) throw new NotFoundException('Production job not found');
    const compilation = await this.prisma.compilation.findFirst({
      where: { orderId: job.orderId, status: 'COMPLETED' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (compilation === null) {
      throw new ConflictException('Completed compilation is required');
    }
    let pageShifts: PageShift[] = [];
    try {
      const generated = await this.productionCompiler.generate(
        user,
        jobId,
        compilation.id,
        profileId,
      );
      pageShifts = generated.pageShifts;
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      const code = productionErrorCode(error);
      const detail = productionErrorDetail(error);
      this.logger.warn(
        {
          errorCode: 'PRODUCTION_NC_GENERATION_FAILED',
          failureCode: code,
          errorMessage: error instanceof Error ? error.message : undefined,
        },
        'Production NC generation failed',
      );
      return this.showProductionJob(
        update,
        user,
        jobId,
        `<b>⚠️ NC не создан</b>\nКод: <code>${escapeHtml(code)}</code>${detail === null ? '' : `\n${escapeHtml(detail)}`}`,
      );
    }
    return this.showProductionJob(
      update,
      user,
      jobId,
      ['<b>✅ NC создан</b>', ...describePageShifts(pageShifts)].join('\n'),
    );
  }

  private async retryProductionGenerationFromUi(
    update: ParsedBotUpdate,
    user: User,
    jobId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionApplication === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    await this.productionApplication.retryFailedGeneration(user, jobId);
    return this.showProductionJob(
      update,
      user,
      jobId,
      '<b>🔁 Задание возвращено в очередь</b>\nМожно снова создать NC.',
    );
  }

  private async sendProductionArtifact(
    update: ParsedBotUpdate,
    user: User,
    artifactId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionCompiler === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const artifact = await this.productionCompiler.getArtifact(
      user,
      artifactId,
    );
    return {
      chatId: update.chatId,
      text: `${artifact.filename}\nSHA-256: ${artifact.sha256}`,
      document: { body: artifact.body, filename: artifact.filename },
      callbackAnswer: '',
    };
  }

  private async showPlotterProfiles(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.plotterProfiles === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const profiles = await this.plotterProfiles.list(user);
    const statusIcon = (status: string) =>
      status === 'VERIFIED' ? '✅' : status === 'DRAFT' ? '📝' : '🗄';
    return this.screen(
      update,
      [
        '<b>🖨 Профиль плоттера</b>',
        '',
        profiles.length === 0
          ? 'Профилей нет — NC для производства создать нельзя.'
          : profiles
              .map(
                (profile) =>
                  `${statusIcon(profile.status)} <code>${escapeHtml(profile.plotterCode)}</code> v${profile.version} · ${escapeHtml(profile.status)}`,
              )
              .join('\n'),
        '',
        'Чтобы загрузить черновик, отправьте <code>.json</code>-файл с подписью <code>/plotter_profile</code>. Шаблон: <code>docs/operations/plotter-profile.example.json</code>.',
        'Черновик становится рабочим только после верификации по чек-листу.',
      ].join('\n'),
      navigationKeyboard(
        profiles.map((profile) => [
          {
            text: `${statusIcon(profile.status)} ${profile.plotterCode} v${profile.version}`,
            callback_data: `pp:v:${profile.id}`,
          },
        ]),
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async uploadPlotterProfile(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.plotterProfiles === undefined ||
      this.telegramFiles === undefined ||
      update.action.kind !== 'document'
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const back = navigationKeyboard([], BOT_CALLBACKS.ADMIN_PLOTTER);
    if (update.action.fileSize > 256_000) {
      return this.screen(
        update,
        '<b>⚠️ Файл слишком большой</b>\n\nПрофиль плоттера — JSON до 256 КБ.',
        back,
      );
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of await this.telegramFiles.download(
      update.action.fileId,
    )) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(String(chunk));
      size += buffer.length;
      if (size > 256_000) {
        return this.screen(
          update,
          '<b>⚠️ Файл слишком большой</b>\n\nПрофиль плоттера — JSON до 256 КБ.',
          back,
        );
      }
      chunks.push(buffer);
    }
    let input: unknown;
    try {
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return this.screen(
        update,
        '<b>⚠️ Это не JSON</b>\n\nПроверьте файл по шаблону <code>docs/operations/plotter-profile.example.json</code>.',
        back,
      );
    }
    const record = this.record(input);
    const missing = ['plotterCode', 'firmwareName', 'firmwareVersion'].find(
      (key) => typeof record?.[key] !== 'string',
    );
    if (
      record === null ||
      missing !== undefined ||
      record.configuration === undefined
    ) {
      return this.screen(
        update,
        `<b>⚠️ Профиль не принят</b>\n\nПоле: <code>${escapeHtml(missing ?? 'configuration')}</code>\nФайл должен содержать plotterCode, firmwareName, firmwareVersion и configuration.`,
        back,
      );
    }
    try {
      const profile = await this.plotterProfiles.createDraft(user, {
        plotterCode: record.plotterCode as string,
        firmwareName: record.firmwareName as string,
        firmwareVersion: record.firmwareVersion as string,
        configuration:
          record.configuration as unknown as PlotterProfileConfiguration,
      });
      return this.showPlotterProfile(
        update,
        user,
        profile.id,
        '<b>✅ Черновик профиля сохранён</b>',
      );
    } catch (error) {
      if (error instanceof PlotterProfileValidationError) {
        return this.screen(
          update,
          `<b>⚠️ Профиль не принят</b>\n\nКод: <code>${escapeHtml(error.message)}</code>\nПоле: <code>configuration.${escapeHtml(error.field)}</code>`,
          back,
        );
      }
      throw error;
    }
  }

  private async handlePlotterProfileAction(
    update: ParsedBotUpdate,
    user: User,
    action: 'v' | 'k' | 'kc' | 'r' | 'rc',
    profileId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.plotterProfiles === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    if (action === 'k') {
      const { profile } = await this.plotterProfiles.get(user, profileId);
      return this.screen(
        update,
        [
          `<b>✅ Верификация ${escapeHtml(profile.plotterCode)} v${profile.version}</b>`,
          '',
          'Подтвердите, что на станке проверено:',
          ...Object.values(HARDWARE_VERIFICATION_ITEMS).map(
            (label, index) => `${index + 1}. ${escapeHtml(label)}`,
          ),
          '',
          `Checksum: <code>${escapeHtml(profile.configurationChecksum.slice(0, 16))}…</code>`,
          'После подтверждения профиль станет рабочим для генерации NC.',
        ].join('\n'),
        navigationKeyboard(
          [
            [
              {
                text: '✅ Всё проверено',
                callback_data: `pp:kc:${profile.id}`,
              },
            ],
          ],
          `pp:v:${profile.id}`,
        ),
      );
    }
    if (action === 'kc') {
      await this.plotterProfiles.verify(
        user,
        profileId,
        COMPLETE_HARDWARE_CHECKLIST,
      );
      return this.showPlotterProfile(
        update,
        user,
        profileId,
        '<b>✅ Профиль верифицирован</b>',
      );
    }
    if (action === 'r') {
      return this.screen(
        update,
        '<b>Снять профиль с производства?</b>\n\nНовые NC по нему создать будет нельзя. Уже созданные файлы останутся в истории.',
        navigationKeyboard(
          [
            [
              {
                text: '🗄 Снять с производства',
                callback_data: `pp:rc:${profileId}`,
              },
            ],
          ],
          `pp:v:${profileId}`,
        ),
      );
    }
    if (action === 'rc') {
      await this.plotterProfiles.retire(user, profileId);
      return this.showPlotterProfile(
        update,
        user,
        profileId,
        '<b>🗄 Профиль снят с производства</b>',
      );
    }
    return this.showPlotterProfile(update, user, profileId);
  }

  private async showPlotterProfile(
    update: ParsedBotUpdate,
    user: User,
    profileId: string,
    notice?: string,
  ): Promise<BotResponse> {
    if (this.plotterProfiles === undefined) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const { profile, configuration } = await this.plotterProfiles.get(
      user,
      profileId,
    );
    const w = configuration.workspace;
    const rows: BotInlineKeyboard['inline_keyboard'] = [];
    if (profile.status === 'DRAFT') {
      rows.push([
        { text: '✅ Верифицировать', callback_data: `pp:k:${profile.id}` },
      ]);
    }
    if (profile.status === 'VERIFIED') {
      rows.push([
        { text: '🗄 Снять с производства', callback_data: `pp:r:${profile.id}` },
      ]);
    }
    return this.screen(
      update,
      [
        ...(notice === undefined ? [] : [notice, '']),
        `<b>🖨 ${escapeHtml(profile.plotterCode)} v${profile.version}</b> · ${escapeHtml(profile.status)}`,
        '',
        `Прошивка: ${escapeHtml(profile.firmwareName)} ${escapeHtml(profile.firmwareVersion)}`,
        `Рабочее поле: X[${w.minXmm}..${w.maxXmm}] Y[${w.minYmm}..${w.maxYmm}] Z[${w.minZmm}..${w.maxZmm}] мм`,
        escapeHtml(describeAxisConvention(configuration.axisDirections)),
        `Ноль: ${escapeHtml(configuration.originDescription)}`,
        `Перо: вверх Z${configuration.penControl.upPositionMm} / вниз Z${configuration.penControl.downPositionMm}`,
        `Подачи: рисование ${configuration.feeds.drawMmPerMinute}, холостые ${configuration.feeds.rapidMmPerMinute} мм/мин`,
        `Замеры: ${escapeHtml(configuration.calibration.measuredAt)}`,
        '',
        '<b>Носители</b>',
        ...configuration.supportedMediaPlacements.map(
          (placement) =>
            `${placement.isVerified ? '✅' : '⚠️'} <code>${escapeHtml(placement.mediaTypeCode)}</code> ${placement.paperWidthMm}×${placement.paperHeightMm} мм · origin (${placement.originXmm}; ${placement.originYmm}) · ${placement.rotationDegrees}° · поле ${placement.printableMarginMm} мм`,
        ),
        '',
        `Checksum: <code>${escapeHtml(profile.configurationChecksum.slice(0, 16))}…</code>`,
      ].join('\n'),
      navigationKeyboard(rows, BOT_CALLBACKS.ADMIN_PLOTTER),
    );
  }

  private async startProductionFromUi(
    update: ParsedBotUpdate,
    user: User,
    jobId: string,
    confirmed: boolean,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    if (!confirmed) {
      return this.screen(
        update,
        [
          '<b>Подтвердите безопасный запуск</b>',
          '',
          'Профиль VERIFIED; лист закреплён; clamps свободны; origin/homing проверены; установлен правильный инструмент; перо поднято; preview и checksum проверены; аварийная остановка доступна.',
          '',
          'Кнопка фиксирует ручное подтверждение и не запускает движение плоттера автоматически.',
        ].join('\n'),
        navigationKeyboard(
          [
            [
              {
                text: '✅ Всё проверено, в работу',
                callback_data: `p:s:c:${jobId}`,
              },
            ],
          ],
          `p:v:${jobId}`,
        ),
      );
    }
    const checklist: OperatorChecklist = {
      profileVerified: true,
      mediaSecured: true,
      clampsClear: true,
      originAndHomingChecked: true,
      correctToolInstalled: true,
      penRaised: true,
      previewChecked: true,
      checksumChecked: true,
      emergencyStopAvailable: true,
    };
    await this.productionRuns.start(user, jobId, checklist);
    return this.showProductionJob(update, user, jobId);
  }

  private async updateProductionOperationFromUi(
    update: ParsedBotUpdate,
    user: User,
    operationId: string,
    action: 'START' | 'COMPLETE',
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const operation = await this.prisma.productionOperation.findUnique({
      where: { id: operationId },
      select: { productionRun: { select: { productionJobId: true } } },
    });
    if (operation === null) {
      throw new NotFoundException('Production operation not found');
    }
    if (action === 'START') {
      await this.productionRuns.startOperation(user, operationId);
    } else {
      await this.productionRuns.completeOperation(user, operationId);
    }
    return this.showProductionJob(
      update,
      user,
      operation.productionRun.productionJobId,
    );
  }

  private async markProductionReadyFromUi(
    update: ParsedBotUpdate,
    user: User,
    jobId: string,
    expectedVersion: number,
    confirmed: boolean,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    if (!confirmed) {
      const job = await this.prisma.productionJob.findUnique({
        where: { id: jobId },
        select: { order: { select: { publicId: true } } },
      });
      if (job === null) {
        throw new NotFoundException('Production job not found');
      }
      return this.screen(
        update,
        [
          '<b>✅ Заказ готов?</b>',
          '',
          `Заказ <code>${escapeHtml(job.order.publicId)}</code> будет отмечен как готовый и передан в выдачу.`,
          'Клиент получит уведомление о согласовании выдачи.',
        ].join('\n'),
        navigationKeyboard(
          [
            [
              {
                text: '✅ Да, готово',
                callback_data: `p:k:c:${jobId}:${expectedVersion}`,
              },
            ],
            [{ text: '↩️ Отмена', callback_data: `p:v:${jobId}` }],
          ],
          `p:v:${jobId}`,
        ),
      );
    }
    let result: MarkJobReadyResult;
    try {
      result = await this.productionRuns.markJobReady(
        user,
        jobId,
        expectedVersion,
      );
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      return this.showProductionJob(
        update,
        user,
        jobId,
        `⚠️ ${escapeHtml(describeMarkReadyConflict(error.message))}`,
      );
    }
    if (result.remainingMandatoryJobs > 0) {
      return this.showProductionJob(
        update,
        user,
        jobId,
        `✅ Задание готово. Осталось заданий по заказу: ${result.remainingMandatoryJobs}`,
      );
    }
    return this.screen(
      update,
      '✅ <b>Заказ передан в выдачу</b>\n\nКлиенту будет предложено согласовать время получения.',
      navigationKeyboard(
        [
          [
            {
              text: '🤝 Открыть выдачу',
              callback_data: BOT_CALLBACKS.ADMIN_DELIVERY,
            },
          ],
          [{ text: '🏭 К заданию', callback_data: `p:v:${jobId}` }],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async finishProductionFromUi(
    update: ParsedBotUpdate,
    user: User,
    runId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const run = await this.prisma.productionRun.findUnique({
      where: { id: runId },
      select: { productionJobId: true },
    });
    if (run === null) throw new NotFoundException('Production run not found');
    await this.productionRuns.finish(user, runId);
    return this.showProductionJob(update, user, run.productionJobId);
  }

  private async generateProductionArtifacts(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionCompiler === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [jobId, compilationId, profileId] = this.commandArgs(update);
    if (
      jobId === undefined ||
      compilationId === undefined ||
      profileId === undefined
    ) {
      return this.reply(
        update,
        'Формат: /production_generate <jobId> <compilationId> <profileId>',
      );
    }
    const job = await this.productionCompiler.generate(
      user,
      jobId,
      compilationId,
      profileId,
    );
    return this.reply(
      update,
      [
        `Production job: ${job.id}`,
        `Статус: ${job.status}`,
        ...job.artifacts.map(
          (artifact) =>
            `${artifact.kind} ${artifact.id} SHA-256 ${artifact.sha256}`,
        ),
      ].join('\n'),
    );
  }

  private async setProductionRank(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionApplication === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [jobId, versionLiteral, rankLiteral, ...reasonParts] =
      this.commandArgs(update);
    const version = Number(versionLiteral);
    const rank = rankLiteral === 'clear' ? null : Number(rankLiteral);
    if (
      jobId === undefined ||
      !Number.isSafeInteger(version) ||
      rankLiteral === undefined ||
      (rank !== null && !Number.isSafeInteger(rank)) ||
      reasonParts.length === 0
    ) {
      return this.reply(
        update,
        'Формат: /production_rank <jobId> <version> <rank|clear> <reason>',
      );
    }
    const job = await this.productionApplication.setManualRank(
      user,
      jobId,
      version,
      rank,
      reasonParts.join(' '),
    );
    return this.reply(
      update,
      `Manual rank обновлён: ${job.manualRank ?? 'clear'}, version ${job.version}.`,
    );
  }

  private async startProductionRun(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [jobId, confirmation] = this.commandArgs(update);
    if (jobId === undefined || confirmation !== 'CONFIRM') {
      return this.reply(
        update,
        [
          'Перед стартом подтвердите: verified profile, закрепление листа, clamps, origin/homing, инструмент, pen-up, preview, checksum и emergency stop.',
          'Формат: /production_start <jobId> CONFIRM',
        ].join('\n'),
      );
    }
    const checklist: OperatorChecklist = {
      profileVerified: true,
      mediaSecured: true,
      clampsClear: true,
      originAndHomingChecked: true,
      correctToolInstalled: true,
      penRaised: true,
      previewChecked: true,
      checksumChecked: true,
      emergencyStopAvailable: true,
    };
    const run = await this.productionRuns.start(user, jobId, checklist);
    return this.reply(
      update,
      [
        `Run ${run.id} запущен вручную.`,
        ...run.operations.map(
          (operation) =>
            `${operation.sequenceNumber}. operation ${operation.id} page ${operation.pageNumber} tool ${operation.toolId} — ${operation.status}`,
        ),
      ].join('\n'),
    );
  }

  private async startProductionOperation(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [operationId] = this.commandArgs(update);
    if (operationId === undefined) {
      return this.reply(
        update,
        'Формат: /production_operation_start <operationId>',
      );
    }
    await this.productionRuns.startOperation(user, operationId);
    return this.reply(
      update,
      'Operation отмечена RUNNING. Это ручной статус, не GRBL acknowledgement.',
    );
  }

  private async completeProductionOperation(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [operationId] = this.commandArgs(update);
    if (operationId === undefined) {
      return this.reply(
        update,
        'Формат: /production_operation_complete <operationId>',
      );
    }
    await this.productionRuns.completeOperation(user, operationId);
    return this.reply(update, 'Operation завершена вручную.');
  }

  private async failProductionOperation(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [operationId, code, ...note] = this.commandArgs(update);
    const allowed = [
      'PAPER_DAMAGED',
      'TOOL_FAILURE',
      'PLOTTER_ALARM_REPORTED_MANUALLY',
      'OTHER',
    ] as const;
    if (
      operationId === undefined ||
      code === undefined ||
      !allowed.includes(code as (typeof allowed)[number]) ||
      note.length === 0
    ) {
      return this.reply(
        update,
        'Формат: /production_operation_fail <operationId> <failureCode> <note>',
      );
    }
    await this.productionRuns.failOperation(
      user,
      operationId,
      code as (typeof allowed)[number],
      note.join(' '),
    );
    return this.reply(update, 'Operation и run отмечены FAILED.');
  }

  private async finishProductionRun(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [runId, confirmation] = this.commandArgs(update);
    if (runId === undefined || confirmation !== 'CONFIRM') {
      return this.reply(update, 'Формат: /production_finish <runId> CONFIRM');
    }
    const run = await this.productionRuns.finish(user, runId);
    return this.reply(update, `Run ${run.id}: ${run.status}.`);
  }

  private async abortProductionRun(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionRuns === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [runId, confirmation, ...reason] = this.commandArgs(update);
    if (
      runId === undefined ||
      confirmation !== 'CONFIRM' ||
      reason.length === 0
    ) {
      return this.reply(
        update,
        'Формат: /production_abort <runId> CONFIRM <reason>',
      );
    }
    await this.productionRuns.abort(user, runId, reason.join(' '));
    return this.reply(update, 'Run прерван и сохранён в истории.');
  }

  private async downloadProductionArtifact(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionCompiler === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [artifactId] = this.commandArgs(update);
    if (artifactId === undefined) {
      return this.reply(update, 'Формат: /production_download <artifactId>');
    }
    const artifact = await this.productionCompiler.getArtifact(
      user,
      artifactId,
    );
    return {
      chatId: update.chatId,
      text: `SHA-256: ${artifact.sha256}`,
      document: { body: artifact.body, filename: artifact.filename },
    };
  }

  private async createProductionReprint(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionApplication === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [sourceJobId, scope, pageLiteral, confirmation, ...reason] =
      this.commandArgs(update);
    const pageNumber = Number(pageLiteral);
    if (
      sourceJobId === undefined ||
      (scope !== 'page' && scope !== 'full') ||
      !Number.isSafeInteger(pageNumber) ||
      confirmation !== 'CONFIRM' ||
      reason.length === 0
    ) {
      return this.reply(
        update,
        'Формат: /production_reprint <sourceJobId> <page|full> <pageNumber|0> CONFIRM <reason>',
      );
    }
    const job = await this.productionApplication.createReprint(
      user,
      sourceJobId,
      {
        kind: scope === 'page' ? 'REPRINT_PAGE' : 'REPRINT_FULL',
        pageNumber: scope === 'page' ? pageNumber : undefined,
        reason: reason.join(' '),
        idempotencyKey: `tg:${update.updateId.toString()}:production-reprint`,
      },
    );
    return this.reply(update, `Reprint job ${job.id} создан: ${job.status}.`);
  }

  private async showArchives(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.archives === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const archives = await this.archives.list(user);
    if (archives.length === 0) {
      return this.screen(
        update,
        '<b>🗄 Архивы</b>\n\nГотовых архивов нет.',
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_OPEN),
      );
    }
    return this.screen(
      update,
      [
        '<b>🗄 Финальные архивы</b>',
        '',
        ...archives.map(
          (archive) =>
            `<b>${escapeHtml(archive.order.publicId)}</b> · версия ${archive.version} · ${this.archiveStatusLabel(archive.status)}${archive.sizeBytes === null ? '' : ` · ${archive.sizeBytes.toString()} байт`}`,
        ),
      ].join('\n'),
      navigationKeyboard(
        archives.flatMap((archive) => [
          [
            {
              text: `⬇️ ${archive.order.publicId} · скачать`,
              callback_data: `a:d:${archive.id}`,
            },
          ],
          [
            {
              text: `🔄 ${archive.order.publicId} · пересобрать`,
              callback_data: `a:r:${archive.order.id}`,
            },
          ],
        ]),
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private archiveStatusLabel(status: string): string {
    return (
      {
        READY: 'готов',
        DOWNLOADED: 'скачан',
        DELETE_SCHEDULED: 'удаление запланировано',
        DELETE_FAILED: 'ошибка удаления',
      }[status] ?? status
    );
  }

  private async handleArchiveAction(
    update: ParsedBotUpdate,
    admin: User,
    action: 'd' | 'c' | 'r' | 'rc',
    entityId: string,
  ): Promise<BotResponse> {
    if (this.archives === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    if (action === 'd') {
      const result = await this.archives.startDownload(
        admin,
        entityId,
        `tg:${update.updateId.toString()}:archive-download`,
      );
      return {
        chatId: update.chatId,
        text: `Архив передан. Размер: ${result.sizeBytes} байт. После проверки файла подтвердите получение.`,
        document: { body: result.stream, filename: result.fileName },
        keyboard: navigationKeyboard(
          [
            [
              {
                text: '✅ Файл получен и проверен',
                callback_data: `a:c:${result.download.id}`,
              },
            ],
          ],
          BOT_CALLBACKS.ADMIN_ARCHIVE,
        ),
        parseMode: 'HTML',
        presentation: 'event',
        deactivateSource: true,
      };
    }
    if (action === 'c') {
      await this.archives.confirmDownload(admin, entityId);
      return this.showArchives(update, admin);
    }
    if (action === 'r') {
      await this.setAdminFlow(admin.id, BotSessionState.ADMIN_PRICING_INPUT, {
        step: 'archiveRegenerateReason',
        orderId: entityId,
      });
      return this.screen(
        update,
        '<b>Причина пересборки</b>\n\nОтправьте короткую причину (до 500 символов). Она попадёт в журнал аудита.',
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_ARCHIVE),
      );
    }
    const session = await this.getSession(admin.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
      flow?.step !== 'archiveRegenerateConfirm' ||
      flow.orderId !== entityId ||
      typeof flow.reason !== 'string'
    ) {
      return this.showArchives(update, admin);
    }
    await this.archives.regenerate(admin, entityId, flow.reason);
    await this.clearFlow(admin.id);
    return this.showArchives(update, admin);
  }

  private async downloadArchive(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.archives === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [archiveId] = this.commandArgs(update);
    if (archiveId === undefined) {
      return this.reply(update, 'Формат: /archive_download <archiveId>');
    }
    const result = await this.archives.startDownload(
      user,
      archiveId,
      `tg:${update.updateId.toString()}:archive-download`,
    );
    return {
      chatId: update.chatId,
      text: [
        `Download ID: ${result.download.id}`,
        `Size: ${result.sizeBytes} bytes`,
        `SHA-256: ${result.sha256}`,
        `После проверки файла: /archive_confirm ${result.download.id} CONFIRM`,
        'Подтверждение один раз запускает 48-часовой срок удаления.',
      ].join('\n'),
      document: { body: result.stream, filename: result.fileName },
    };
  }

  private async confirmArchiveDownload(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.archives === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [downloadId, confirmation] = this.commandArgs(update);
    if (downloadId === undefined || confirmation !== 'CONFIRM') {
      return this.reply(
        update,
        'Формат: /archive_confirm <downloadId> CONFIRM',
      );
    }
    const archive = await this.archives.confirmDownload(user, downloadId);
    return this.reply(
      update,
      `Скачивание подтверждено. Удаление ZIP: ${archive.deleteAfter?.toISOString() ?? '-'}.`,
    );
  }

  private async regenerateArchive(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.archives === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [orderId, confirmation, ...reason] = this.commandArgs(update);
    if (
      orderId === undefined ||
      confirmation !== 'CONFIRM' ||
      reason.length === 0
    ) {
      return this.reply(
        update,
        'Формат: /archive_regenerate <orderId> CONFIRM <reason>',
      );
    }
    const archive = await this.archives.regenerate(
      user,
      orderId,
      reason.join(' '),
    );
    return this.reply(
      update,
      `Архив ${archive.id}, версия ${archive.version}, поставлен в очередь.`,
    );
  }

  private async showDeliveries(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.deliveries === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const deliveries = await this.deliveries.listForAdmin(user);
    if (deliveries.length === 0) {
      return this.screen(
        update,
        '<b>🤝 Выдача</b>\n\nАктивных встреч и передач нет.',
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_OPEN),
      );
    }
    const rows = deliveries.flatMap((delivery) => {
      const actions: Array<Array<{ text: string; callback_data: string }>> = [];
      if (delivery.status === 'SCHEDULING' || delivery.status === 'SCHEDULED') {
        actions.push([
          {
            text: `🗓 ${delivery.order.publicId} · предложить время`,
            callback_data: `d:p:${delivery.id}`,
          },
        ]);
      }
      if (
        delivery.type === 'CLIENT_NOTEBOOK_INTAKE' &&
        delivery.status === 'SCHEDULED'
      ) {
        actions.push([
          {
            text: `📓 ${delivery.order.publicId} · принять тетрадь`,
            callback_data: `d:i:${delivery.id}:${delivery.version}`,
          },
        ]);
      }
      if (
        delivery.type === 'FINAL_DELIVERY' &&
        delivery.status === 'SCHEDULED'
      ) {
        actions.push([
          {
            text: `✅ ${delivery.order.publicId} · подтвердить передачу`,
            callback_data: `d:h:${delivery.id}:${delivery.version}`,
          },
        ]);
      }
      return actions;
    });
    return this.screen(
      update,
      [
        '<b>🤝 Выдача и приём носителей</b>',
        '',
        ...deliveries.map(
          (delivery) =>
            `<b>${escapeHtml(delivery.order.publicId)}</b> · ${this.deliveryTypeLabel(delivery.type)} · ${this.deliveryStatusLabel(delivery.status)}`,
        ),
      ].join('\n'),
      navigationKeyboard(
        [
          ...rows,
          [
            {
              text: '🔄 Обновить',
              callback_data: BOT_CALLBACKS.ADMIN_DELIVERY,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private deliveryTypeLabel(type: string): string {
    return type === 'CLIENT_NOTEBOOK_INTAKE'
      ? 'приём тетради'
      : 'финальная выдача';
  }

  private deliveryStatusLabel(status: string): string {
    return (
      {
        SCHEDULING: 'нужно согласовать время',
        SCHEDULED: 'встреча согласована',
        HANDED_OVER: 'ожидается подтверждение клиента',
        CONFIRMED: 'завершено',
        CANCELLED: 'отменено',
      }[status] ?? status
    );
  }

  private async createDeliveryProposal(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.deliveries === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [
      deliveryId,
      rawVersion,
      rawStartsAt,
      rawEndsAt,
      rawExpiresAt,
      ...location
    ] = this.commandArgs(update);
    const expectedVersion = Number(rawVersion);
    const startsAt = new Date(rawStartsAt ?? '');
    const endsAt = new Date(rawEndsAt ?? '');
    const expiresAt =
      rawExpiresAt === 'default' ? undefined : new Date(rawExpiresAt ?? '');
    if (
      deliveryId === undefined ||
      !Number.isSafeInteger(expectedVersion) ||
      Number.isNaN(startsAt.getTime()) ||
      Number.isNaN(endsAt.getTime()) ||
      (expiresAt !== undefined && Number.isNaN(expiresAt.getTime())) ||
      location.length === 0
    ) {
      return this.reply(
        update,
        'Формат: /delivery_propose <deliveryId> <version> <startsISO> <endsISO> <expiresISO|default> <location>',
      );
    }
    const proposal = await this.deliveries.createProposal(user, deliveryId, {
      location: location.join(' '),
      startsAt,
      endsAt,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      expectedVersion,
    });
    return this.reply(
      update,
      [
        `Proposal ${proposal.id} создан до ${proposal.expiresAt.toISOString()}.`,
        `Клиент принимает: /delivery_accept ${proposal.id} ${proposal.version}`,
        `Отклоняет: /delivery_decline ${proposal.id} ${proposal.version} <message>`,
      ].join('\n'),
    );
  }

  private async handleAdminDeliveryAction(
    update: ParsedBotUpdate,
    admin: User,
    action:
      | 'proposal'
      | 'intake'
      | 'intake-confirm'
      | 'handover'
      | 'handover-confirm',
    deliveryId: string,
    expectedVersion?: number,
  ): Promise<BotResponse> {
    if (this.deliveries === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const delivery = await this.deliveries.getForAdmin(admin, deliveryId);
    if (delivery === null) return this.showDeliveries(update, admin);

    if (action === 'proposal') {
      await this.setAdminFlow(admin.id, BotSessionState.ADMIN_PRICING_INPUT, {
        step: 'deliveryLocation',
        deliveryId,
        expectedVersion: delivery.version,
      });
      return this.screen(
        update,
        `<b>🗓 ${escapeHtml(delivery.order.publicId)} · место встречи</b>\n\nОтправьте адрес или понятное описание места (до 300 символов).`,
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_DELIVERY),
      );
    }

    if (!Number.isSafeInteger(expectedVersion)) {
      return this.showDeliveries(update, admin);
    }
    if (action === 'intake') {
      if (delivery.version !== expectedVersion) {
        return this.showDeliveries(update, admin);
      }
      await this.setAdminFlow(admin.id, BotSessionState.ADMIN_PRICING_INPUT, {
        step: 'deliveryIntakeDescription',
        deliveryId,
        expectedVersion,
      });
      return this.screen(
        update,
        `<b>📓 ${escapeHtml(delivery.order.publicId)} · приём тетради</b>\n\nОпишите тетрадь без персональных данных: формат, цвет обложки и отличительные признаки (до 200 символов).`,
        navigationKeyboard([], BOT_CALLBACKS.ADMIN_DELIVERY),
      );
    }
    if (action === 'intake-confirm') {
      const session = await this.getSession(admin.id);
      const flow = this.record(session?.flowData);
      if (
        session?.state !== BotSessionState.ADMIN_PRICING_INPUT ||
        flow?.step !== 'deliveryIntakeConfirm' ||
        flow.deliveryId !== deliveryId ||
        flow.expectedVersion !== expectedVersion ||
        typeof flow.description !== 'string'
      ) {
        return this.showDeliveries(update, admin);
      }
      await this.deliveries.confirmNotebookIntake(
        admin,
        deliveryId,
        expectedVersion!,
        flow.description,
      );
      await this.clearFlow(admin.id);
      return this.showDeliveries(update, admin);
    }
    if (action === 'handover') {
      if (delivery.version !== expectedVersion) {
        return this.showDeliveries(update, admin);
      }
      return this.screen(
        update,
        `<b>Подтвердить передачу заказа ${escapeHtml(delivery.order.publicId)}?</b>\n\nДействие зафиксирует физическую передачу и может завершить заказ согласно действующей политике.`,
        navigationKeyboard(
          [
            [
              {
                text: '✅ Да, заказ передан',
                callback_data: `d:hc:${deliveryId}:${expectedVersion}`,
              },
            ],
          ],
          BOT_CALLBACKS.ADMIN_DELIVERY,
        ),
      );
    }
    await this.deliveries.handOver(admin, deliveryId, expectedVersion!);
    return this.showDeliveries(update, admin);
  }

  private async respondToDelivery(
    update: ParsedBotUpdate,
    user: User,
    action: 'ACCEPT' | 'DECLINE',
  ): Promise<BotResponse> {
    if (this.deliveries === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const [proposalId, rawVersion, ...message] = this.commandArgs(update);
    const expectedVersion = Number(rawVersion);
    if (proposalId === undefined || !Number.isSafeInteger(expectedVersion)) {
      return this.reply(
        update,
        `Формат: /delivery_${action === 'ACCEPT' ? 'accept' : 'decline'} <proposalId> <version> [message]`,
      );
    }
    const proposal = await this.deliveries.respond(
      user,
      proposalId,
      expectedVersion,
      action,
      message.join(' '),
    );
    return this.reply(update, `Предложение: ${proposal.status}.`);
  }

  private async respondToDeliveryFromUi(
    update: ParsedBotUpdate,
    user: User,
    proposalId: string,
    expectedVersion: number,
    action: 'ACCEPT' | 'DECLINE',
  ): Promise<BotResponse> {
    if (this.deliveries === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const proposal = await this.deliveries.respond(
      user,
      proposalId,
      expectedVersion,
      action,
      '',
    );
    return {
      ...this.screen(
        update,
        `<b>${action === 'ACCEPT' ? '✅ Встреча принята' : 'Предложение отклонено'}</b>\n\nАктуальный статус: ${escapeHtml(proposal.status)}.`,
        {
          inline_keyboard: [
            [{ text: '🏠 Главное меню', callback_data: 'event:home' }],
          ],
        },
      ),
      presentation: 'event',
      deactivateSource: true,
    };
  }

  private async handOverDelivery(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.deliveries === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [deliveryId, rawVersion, confirmation] = this.commandArgs(update);
    const expectedVersion = Number(rawVersion);
    if (
      deliveryId === undefined ||
      !Number.isSafeInteger(expectedVersion) ||
      confirmation !== 'CONFIRM'
    ) {
      return this.reply(
        update,
        'Формат: /delivery_handover <deliveryId> <version> CONFIRM',
      );
    }
    const delivery = await this.deliveries.handOver(
      user,
      deliveryId,
      expectedVersion,
    );
    return this.reply(
      update,
      `Передача зафиксирована: ${delivery.status}. Клиент: /delivery_confirm ${delivery.id}`,
    );
  }

  private async confirmDeliveryReceipt(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.deliveries === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const [deliveryId] = this.commandArgs(update);
    if (deliveryId === undefined) {
      return this.reply(update, 'Формат: /delivery_confirm <deliveryId>');
    }
    const delivery = await this.deliveries.confirmReceipt(user, deliveryId);
    return this.reply(update, `Получение подтверждено: ${delivery.status}.`);
  }

  private async confirmDeliveryReceiptFromUi(
    update: ParsedBotUpdate,
    user: User,
    deliveryId: string,
  ): Promise<BotResponse> {
    if (this.deliveries === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const delivery = await this.deliveries.confirmReceipt(user, deliveryId);
    return {
      ...this.screen(
        update,
        `<b>✅ Получение подтверждено</b>\n\nСтатус: ${escapeHtml(delivery.status)}.`,
        {
          inline_keyboard: [
            [{ text: '🏠 Главное меню', callback_data: 'event:home' }],
          ],
        },
      ),
      presentation: 'event',
      deactivateSource: true,
    };
  }

  private async confirmNotebookIntake(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.deliveries === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [deliveryId, rawVersion, confirmation, ...description] =
      this.commandArgs(update);
    const expectedVersion = Number(rawVersion);
    if (
      deliveryId === undefined ||
      !Number.isSafeInteger(expectedVersion) ||
      confirmation !== 'CONFIRM' ||
      description.length === 0
    ) {
      return this.reply(
        update,
        'Формат: /notebook_intake <deliveryId> <version> CONFIRM <description>',
      );
    }
    const delivery = await this.deliveries.confirmNotebookIntake(
      user,
      deliveryId,
      expectedVersion,
      description.join(' '),
    );
    return this.reply(update, `Тетрадь принята: ${delivery.status}.`);
  }

  private async installCompilerAsset(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.compilerResources === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [profileId] = this.commandArgs(update);
    if (profileId === undefined) {
      return this.reply(
        update,
        'Формат: /compiler_install_asset <handwritingProfileId>',
      );
    }
    const asset = await this.compilerResources.installPrototypeAsset(
      user,
      profileId,
    );
    return this.reply(
      update,
      `Prototype asset установлен: ${asset.id}, version ${asset.version}.`,
    );
  }

  private async startCompilation(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.compilations === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [orderId] = this.commandArgs(update);
    if (orderId === undefined) {
      return this.reply(update, 'Формат: /compile <orderId>');
    }
    const compilation = await this.compilations.startCompilation(
      user,
      orderId,
      `tg:${update.updateId.toString()}:compile:${orderId}`,
    );
    return this.reply(
      update,
      `Compilation ${compilation.id}: ${compilation.status}.`,
    );
  }

  private async showCompilationStatus(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.compilations === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [compilationId] = this.commandArgs(update);
    if (compilationId === undefined) {
      return this.reply(update, 'Формат: /compilation_status <compilationId>');
    }
    const compilation = await this.compilations.getCompilationStatus(
      user,
      compilationId,
    );
    const previews = compilation.artifacts
      .filter((artifact) => artifact.kind === 'SVG_PREVIEW')
      .map(
        (artifact) =>
          `page ${artifact.pageNumber ?? '?'}: artifact ${artifact.id}`,
      );
    const statistics =
      compilation.statistics === null
        ? ''
        : `\nStatistics: ${JSON.stringify(compilation.statistics)}`;
    return this.reply(
      update,
      [
        `Compilation ${compilation.id}: ${compilation.status}.`,
        compilation.failureCode === null
          ? ''
          : `Error: ${compilation.failureCode}.`,
        ...previews,
        statistics,
      ]
        .filter((line) => line.length > 0)
        .join('\n'),
    );
  }

  private async showCompilationPreview(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.compilations === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [compilationId, rawPageNumber] = this.commandArgs(update);
    const pageNumber = Number(rawPageNumber);
    if (
      compilationId === undefined ||
      !Number.isSafeInteger(pageNumber) ||
      pageNumber <= 0
    ) {
      return this.reply(
        update,
        'Формат: /compilation_preview <compilationId> <pageNumber>',
      );
    }
    const compilation = await this.compilations.getCompilationStatus(
      user,
      compilationId,
    );
    const preview = compilation.artifacts.find(
      (artifact) =>
        artifact.kind === 'SVG_PREVIEW' && artifact.pageNumber === pageNumber,
    );
    if (preview === undefined) {
      return this.reply(update, 'SVG preview для этой страницы не найден.');
    }
    const artifact = await this.compilations.getArtifact(user, preview.id);
    return {
      chatId: update.chatId,
      text: `Compilation ${compilationId}, page ${pageNumber}.`,
      document: {
        body: artifact.body,
        filename: `compilation-${compilationId}-page-${pageNumber}.svg`,
      },
    };
  }

  private async startOrder(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.catalogReadiness !== undefined) {
      const readiness = await this.catalogReadiness.check();
      if (!readiness.ready) {
        void this.catalogReadiness.reconcile();
        return this.screen(
          update,
          '<b>⚠️ Оформление временно недоступно</b>\n\nМы уже сообщили владельцу о настройке каталога. Твой черновик и данные не потеряны.\n\n<i>Попробуй снова позже или свяжись с поддержкой.</i>',
          navigationKeyboard([
            [
              {
                text: '🔄 Повторить',
                callback_data: BOT_CALLBACKS.NEW_ORDER,
              },
            ],
            [
              {
                text: '📞 Поддержка',
                callback_data: BOT_CALLBACKS.SUPPORT,
              },
            ],
          ]),
        );
      }
    }
    if (this.orders === undefined)
      return this.reply(update, BOT_MESSAGES.NEW_ORDER);
    const order = await this.orders.createOrGetDraft(
      user,
      `tg:${update.updateId.toString()}:order-create`,
    );
    const summary = await this.orders.getSummary(user, order.id);
    if (summary.status === 'AWAITING_PAYMENT') {
      return this.showOrderCard(update, user, order.id);
    }
    return this.resolveOrderStep(update, user, order.id, summary);
  }

  private async showTariffSelection(
    update: ParsedBotUpdate,
  ): Promise<BotResponse> {
    const tariffs = (await this.catalogQuery?.listPublishedTariffs()) ?? [];
    if (tariffs.length === 0) {
      return this.screen(
        update,
        '<b>📝 Новый заказ</b>\n\nСейчас нет опубликованных тарифов, поэтому корректный расчёт и оформление временно недоступны. Попробуйте позже или обратитесь в поддержку.',
        navigationKeyboard([
          [
            {
              text: '🔄 Проверить тарифы',
              callback_data: BOT_CALLBACKS.NEW_ORDER,
            },
          ],
        ]),
      );
    }
    return this.screen(
      update,
      [
        '<b>Оформление · шаг 1</b>',
        '',
        '<b>Выбери тариф</b>',
        'Цена и состав берутся из действующего прайса. Итог появится после анализа DOCX и настроек.',
        '',
        ...tariffs.flatMap((tariff) => [
          `<b>${escapeHtml(tariff.displayName)}</b> · ${formatKgs(tariff.pricePerPageKgs)}/стр.`,
          escapeHtml(tariff.description),
          '',
        ]),
      ].join('\n'),
      navigationKeyboard([
        ...tariffs.map((tariff) => [
          {
            text: tariff.displayName,
            callback_data: `order:t:${tariff.id}`,
          },
        ]),
        [
          {
            text: '✖️ Отменить',
            callback_data: BOT_CALLBACKS.ORDER_CANCEL,
          },
        ],
      ]),
    );
  }

  private async chooseTariff(
    update: ParsedBotUpdate,
    user: User,
    tariffVersionId: string,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_TARIFF ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const tariffs = (await this.catalogQuery?.listPublishedTariffs()) ?? [];
    if (!tariffs.some((tariff) => tariff.id === tariffVersionId)) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.orders.selectTariff(
      user,
      session.orderId,
      tariffVersionId,
      `tg:${update.updateId.toString()}:tariff`,
    );
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_MEDIA,
      session.orderId,
      undefined,
      {},
    );
    return this.mediaResponse(update);
  }

  private deadlineResponse(update: ParsedBotUpdate): BotResponse {
    return this.screen(
      update,
      `<b>Оформление · желаемый срок</b>\n\n${BOT_MESSAGES.NEW_ORDER}`,
      navigationKeyboard([
        [
          {
            text: '✖️ Отменить',
            callback_data: BOT_CALLBACKS.ORDER_CANCEL,
          },
        ],
      ]),
    );
  }

  private async backToDeadline(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (session?.orderId === null || session?.orderId === undefined) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_DEADLINE,
      session.orderId,
      undefined,
      this.orderFlowData(session.flowData),
    );
    return this.deadlineResponse(update);
  }

  private async backToUrgency(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (session?.orderId === null || session?.orderId === undefined) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_URGENCY,
      session.orderId,
      undefined,
      this.orderFlowData(session.flowData),
    );
    return this.urgencyResponse(update);
  }

  private async backToMedia(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (session?.orderId === null || session?.orderId === undefined) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_MEDIA,
      session.orderId,
      undefined,
      this.orderFlowData(session.flowData),
    );
    return this.mediaResponse(update);
  }

  private async createPricingDraft(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.isPricingAdmin(user)) ||
      this.pricingConfiguration === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const draft = await this.pricingConfiguration.createDraft(user);
    return this.reply(
      update,
      `Draft v${draft.version}\nID: ${draft.id}\nChecksum: ${draft.checksum}`,
    );
  }

  private async setPricingTariff(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.isPricingAdmin(user)) ||
      this.pricingConfiguration === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [draftId, tariffVersionId, amount] = this.commandArgs(update);
    if (
      draftId === undefined ||
      tariffVersionId === undefined ||
      amount === undefined
    ) {
      return this.reply(
        update,
        'Формат: /pricing_set_tariff <draftId> <tariffVersionId> <KGS>',
      );
    }
    const draft = await this.pricingConfiguration.setTariffPrice(
      user,
      draftId,
      tariffVersionId,
      amount,
    );
    return this.reply(
      update,
      `Правило сохранено. Новый checksum: ${draft.checksum}`,
    );
  }

  private async setPricingValidity(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.isPricingAdmin(user)) ||
      this.pricingConfiguration === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [draftId, rawMinutes] = this.commandArgs(update);
    const minutes = rawMinutes === undefined ? Number.NaN : Number(rawMinutes);
    if (draftId === undefined || !Number.isSafeInteger(minutes)) {
      return this.reply(
        update,
        'Формат: /pricing_set_validity <draftId> <minutes>',
      );
    }
    const draft = await this.pricingConfiguration.setQuoteValidityMinutes(
      user,
      draftId,
      minutes,
    );
    return this.reply(
      update,
      `Срок quote сохранён. Новый checksum: ${draft.checksum}`,
    );
  }

  private async setPricingRounding(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.isPricingAdmin(user)) ||
      this.pricingConfiguration === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [draftId, mode, rawScale] = this.commandArgs(update);
    const scale = Number(rawScale);
    if (
      draftId === undefined ||
      (mode !== 'HALF_UP' && mode !== 'UP') ||
      (scale !== 0 && scale !== 2)
    ) {
      return this.reply(
        update,
        'Формат: /pricing_set_rounding <draftId> <HALF_UP|UP> <0|2>',
      );
    }
    const draft = await this.pricingConfiguration.setRoundingPolicy(
      user,
      draftId,
      mode,
      scale,
    );
    return this.reply(
      update,
      `Округление сохранено. Новый checksum: ${draft.checksum}`,
    );
  }

  private async previewPricing(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.isPricingAdmin(user)) ||
      this.pricingConfiguration === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [draftId] = this.commandArgs(update);
    if (draftId === undefined)
      return this.reply(update, 'Формат: /pricing_preview <draftId>');
    const preview = await this.pricingConfiguration.preview(draftId);
    await this.pricingConfiguration.validateDraft(draftId);
    return this.reply(
      update,
      `Draft v${preview.version} валиден. Изменён: ${preview.changed ? 'да' : 'нет'}\nChecksum для подтверждения: ${preview.checksum}`,
    );
  }

  private async publishPricing(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.isPricingAdmin(user)) ||
      this.pricingConfiguration === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [draftId, confirmedChecksum] = this.commandArgs(update);
    if (draftId === undefined || confirmedChecksum === undefined) {
      return this.reply(
        update,
        'Формат: /pricing_publish <draftId> <checksum>',
      );
    }
    const published = await this.pricingConfiguration.publish(
      user,
      draftId,
      confirmedChecksum,
    );
    return this.reply(
      update,
      `Прайс v${published.version} опубликован. Checksum: ${published.checksum}`,
    );
  }

  private commandArgs(update: ParsedBotUpdate): string[] {
    return update.action.kind === 'command' ? update.action.args : [];
  }

  private async createCatalogTariff(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (!(await this.isPricingAdmin(user)) || this.catalogAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [rawCode, price, rawValidFrom, rawName] = this.commandArgs(update);
    const code = Object.values(TariffCode).find((item) => item === rawCode);
    const validFrom =
      rawValidFrom === undefined ? null : new Date(rawValidFrom);
    if (
      code === undefined ||
      price === undefined ||
      validFrom === null ||
      !Number.isFinite(validFrom.getTime()) ||
      rawName === undefined
    ) {
      return this.reply(
        update,
        'Формат: /catalog_tariff_create <BASIC|MEDICAL|DRAFTING> <KGS> <ISO-date> <name_with_underscores>',
      );
    }
    const name = rawName.replaceAll('_', ' ');
    const version = await this.catalogAdmin.createTariffVersion(user, {
      code,
      displayName: name,
      description: name,
      pricePerPageKgs: price,
      includedDrawingCount: 0,
      validFrom,
    });
    return this.reply(
      update,
      `TariffVersion создан: ${version.id}. Тариф нужно отдельно активировать и добавить в pricing draft.`,
    );
  }

  private async createCatalogTool(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.isPricingAdmin(user)) ||
      this.catalogPricingAdmin === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [code, rawType, color, rawPrice, rawName] = this.commandArgs(update);
    const type = Object.values(ToolType).find((item) => item === rawType);
    if (
      code === undefined ||
      type === undefined ||
      color === undefined ||
      rawPrice === undefined ||
      rawName === undefined
    ) {
      return this.reply(
        update,
        'Формат: /catalog_tool_create <code> <PEN|PENCIL> <color> <surcharge_per_category> <name_with_underscores>',
      );
    }
    const result = await this.catalogPricingAdmin.createTool(user, {
      code,
      type,
      color,
      displayName: rawName.replaceAll('_', ' '),
      operationId: `tg:${update.updateId.toString()}:catalog:tool`,
      charges: Object.fromEntries(
        SUPPORTED_TOOL_PRICING_CATEGORIES.map((category) => [
          category,
          rawPrice,
        ]),
      ) as Record<(typeof SUPPORTED_TOOL_PRICING_CATEGORIES)[number], string>,
    });
    return this.reply(
      update,
      result.state === 'CONFLICTING_CODE'
        ? 'Код уже занят сущностью с другими данными.'
        : `Инструмент ${result.item?.id ?? ''} активирован и доступен в опубликованном прайсе v${result.publishedVersion}.`,
    );
  }

  private async createCatalogMedia(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.isPricingAdmin(user)) ||
      this.catalogPricingAdmin === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [code, rawKind, rawPrice, rawName] = this.commandArgs(update);
    if (
      code === undefined ||
      (rawKind !== OrderMediaType.SEPARATE_SHEETS &&
        rawKind !== OrderMediaType.CLIENT_NOTEBOOK) ||
      rawPrice === undefined ||
      rawName === undefined
    ) {
      return this.reply(
        update,
        'Формат: /catalog_media_create <code> <SEPARATE_SHEETS|CLIENT_NOTEBOOK> <surcharge_once> <name_with_underscores>',
      );
    }
    const result = await this.catalogPricingAdmin.createMedia(user, {
      code,
      displayName: rawName.replaceAll('_', ' '),
      kind: rawKind,
      requiresMeeting: rawKind === OrderMediaType.CLIENT_NOTEBOOK,
      priceKgs: rawPrice,
      operationId: `tg:${update.updateId.toString()}:catalog:media`,
    });
    return this.reply(
      update,
      result.state === 'CONFLICTING_CODE'
        ? 'Код уже занят сущностью с другими данными.'
        : `Носитель ${result.item?.id ?? ''} активирован и доступен в опубликованном прайсе v${result.publishedVersion}.`,
    );
  }

  private async createCatalogHandwriting(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (!(await this.isPricingAdmin(user)) || this.catalogAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [rawName] = this.commandArgs(update);
    if (rawName === undefined) {
      return this.reply(
        update,
        'Формат: /catalog_handwriting_create <name_with_underscores>',
      );
    }
    const profile = await this.catalogAdmin.createPresetHandwriting(
      user,
      rawName.replaceAll('_', ' '),
    );
    return this.reply(
      update,
      `HandwritingProfile создан: ${profile.id}. По умолчанию DRAFT.`,
    );
  }

  private async setCatalogActive(
    update: ParsedBotUpdate,
    user: User,
    kind: 'tariff' | 'tool' | 'media',
  ): Promise<BotResponse> {
    if (!(await this.isPricingAdmin(user)) || this.catalogAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [id, rawActive] = this.commandArgs(update);
    if (id === undefined || (rawActive !== 'on' && rawActive !== 'off')) {
      return this.reply(update, 'Укажите ID и on или off.');
    }
    const active = rawActive === 'on';
    if (kind === 'tariff')
      await this.catalogAdmin.setTariffActive(user, id, active);
    if (kind === 'tool')
      await this.catalogAdmin.setToolActive(user, id, active);
    if (kind === 'media')
      await this.catalogAdmin.setMediaTypeActive(user, id, active);
    return this.reply(
      update,
      `Catalog item ${active ? 'активирован' : 'деактивирован'}.`,
    );
  }

  private async setCatalogHandwritingStatus(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (!(await this.isPricingAdmin(user)) || this.catalogAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [id, rawStatus] = this.commandArgs(update);
    const status = Object.values(HandwritingProfileStatus).find(
      (item) => item === rawStatus,
    );
    if (id === undefined || status === undefined) {
      return this.reply(
        update,
        'Формат: /catalog_handwriting_status <id> <DRAFT|ACTIVE|INACTIVE>',
      );
    }
    await this.catalogAdmin.setHandwritingStatus(user, id, status);
    return this.reply(update, `Статус почерка изменён на ${status}.`);
  }

  private async isPricingAdmin(user: User): Promise<boolean> {
    return (
      user.role === UserRole.ADMIN &&
      this.adminGuard.canActivate(user.telegramId)
    );
  }

  private async handleText(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (session !== null && PAYMENT_CONFIG_STATES.has(session.state)) {
      return this.handlePaymentConfigText(update, user, session);
    }
    if (
      session?.state === BotSessionState.AWAITING_SUPPORT_MESSAGE &&
      update.action.kind === 'text'
    ) {
      if (this.support === undefined)
        return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
      const flow = this.record(session.flowData);
      const ticket =
        flow?.step === 'reply' && typeof flow.ticketId === 'string'
          ? await this.support.addUserMessage(
              user,
              flow.ticketId,
              update.action.text,
              update.updateId,
            )
          : await this.support.createTicket(
              user,
              update.action.text,
              update.updateId,
              typeof flow?.orderId === 'string' ? flow.orderId : undefined,
            );
      await this.clearSession(user.id);
      return this.screen(
        update,
        `<b>✅ Сообщение отправлено</b>\n\nНомер обращения: <code>${escapeHtml(ticket.publicId)}</code>\nСтатус: ${this.supportStatus(ticket.status)}`,
        navigationKeyboard([
          [
            {
              text: '📋 Мои обращения',
              callback_data: BOT_CALLBACKS.MY_SUPPORT,
            },
          ],
        ]),
      );
    }
    if (
      session?.state === BotSessionState.AWAITING_SUPPORT_REPLY &&
      update.action.kind === 'text'
    ) {
      if (
        !(await this.adminGuard.canActivate(user.telegramId)) ||
        this.support === undefined
      ) {
        return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      const flow = this.record(session.flowData);
      if (typeof flow?.ticketId !== 'string') {
        return this.reply(update, BOT_MESSAGES.STALE_SCREEN);
      }
      const ticket = await this.support.addAdminMessage(
        user,
        flow.ticketId,
        update.action.text,
        update.updateId,
      );
      await this.clearSession(user.id);
      return this.screen(
        update,
        `<b>✅ Ответ отправлен</b>\n\nОбращение <code>${escapeHtml(ticket.publicId)}</code> ожидает клиента.`,
        navigationKeyboard([], `admin:support:view:${ticket.id}`),
      );
    }
    if (session?.state === BotSessionState.CUSTOM_HANDWRITING_WIZARD) {
      return this.handleCustomHandwritingText(update, user, session.flowData);
    }
    if (
      session?.state === BotSessionState.ADMIN_AWAITING_ORDER_SEARCH &&
      update.action.kind === 'text'
    ) {
      return this.showAdminOrders(update, user, update.action.text, 0);
    }
    if (
      session?.state === BotSessionState.ADMIN_TARIFF_WIZARD ||
      session?.state === BotSessionState.ADMIN_PRICING_INPUT
    ) {
      if (!(await this.isPricingAdmin(user))) {
        return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      return this.handleAdminText(update, user, session);
    }
    if (
      session?.state === BotSessionState.AWAITING_PAYMENT_EVIDENCE &&
      session.orderId !== null &&
      update.action.kind === 'text'
    ) {
      return this.handlePaymentEvidenceText(update, user, session);
    }
    if (
      session?.state !== BotSessionState.AWAITING_DEADLINE ||
      session.orderId === null ||
      this.orders === undefined ||
      update.action.kind !== 'text'
    ) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    const deadline = this.parseBishkekDeadline(update.action.text);
    if (deadline === null)
      return this.reply(update, BOT_MESSAGES.ORDER_DATE_INVALID);
    await this.orders.configure(
      user,
      session.orderId,
      { requestedDeadline: deadline },
      `tg:${update.updateId.toString()}:deadline`,
    );
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_URGENCY,
      session.orderId,
      undefined,
      this.orderFlowData(session.flowData),
    );
    return this.urgencyResponse(update);
  }

  private async handleCustomHandwritingText(
    update: ParsedBotUpdate,
    user: User,
    flowData: unknown,
  ): Promise<BotResponse> {
    if (this.customHandwriting === undefined || update.action.kind !== 'text') {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    const flow = this.record(flowData);
    const name = update.action.text.trim();
    if (flow?.step === 'name') {
      const blocker = await this.customHandwritingBlocker();
      if (blocker !== null) {
        await this.clearSession(user.id);
        return this.handwritingSetupUnavailableScreen(update, blocker);
      }
      const profile = await this.customHandwriting.create(user, name);
      // Step 2 of 5: the personal template is sent right away.
      return this.sendHandwritingTemplate(update, user, profile.id);
    }
    if (flow?.step === 'rename' && typeof flow.profileId === 'string') {
      await this.customHandwriting.rename(user, flow.profileId, name);
      await this.clearSession(user.id);
      return this.showCustomHandwritingCard(update, user, flow.profileId);
    }
    return this.reply(
      update,
      'Сейчас ожидается заполненный PDF-шаблон. Отправь его документом или вернись в «Мои шрифты».',
    );
  }

  private async handleAdminText(
    update: ParsedBotUpdate,
    user: User,
    session: Awaited<ReturnType<BotService['getSession']>>,
  ): Promise<BotResponse> {
    if (update.action.kind !== 'text' || session === null) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    const text = update.action.text.trim();
    if (session.state === BotSessionState.ADMIN_PRICING_INPUT) {
      const flow = this.record(session.flowData);
      if (
        flow?.step === 'archiveRegenerateReason' &&
        typeof flow.orderId === 'string'
      ) {
        if (text.length === 0 || [...text].length > 500) {
          return this.reply(
            update,
            'Причина должна содержать от 1 до 500 символов.',
          );
        }
        await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
          step: 'archiveRegenerateConfirm',
          orderId: flow.orderId,
          reason: text,
        });
        return this.screen(
          update,
          `<b>Подтвердить пересборку архива?</b>\n\nПричина: ${escapeHtml(text)}`,
          navigationKeyboard(
            [
              [
                {
                  text: '✅ Пересобрать',
                  callback_data: `a:rc:${flow.orderId}`,
                },
              ],
            ],
            BOT_CALLBACKS.ADMIN_ARCHIVE,
          ),
        );
      }
      if (
        flow?.step === 'deliveryLocation' &&
        typeof flow.deliveryId === 'string' &&
        typeof flow.expectedVersion === 'number'
      ) {
        if (text.length === 0 || [...text].length > 300) {
          return this.reply(
            update,
            'Укажите место длиной от 1 до 300 символов.',
          );
        }
        await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
          ...flow,
          step: 'deliveryStartsAt',
          location: text,
        });
        return this.screen(
          update,
          '<b>Начало встречи</b>\n\nВведите будущие дату и время в формате ДД.ММ.ГГГГ ЧЧ:ММ (Бишкек).',
          navigationKeyboard([], BOT_CALLBACKS.ADMIN_DELIVERY),
        );
      }
      if (flow?.step === 'deliveryStartsAt') {
        const startsAt = this.parseBishkekDeadline(text);
        if (startsAt === null) {
          return this.reply(
            update,
            'Введите будущую дату в формате ДД.ММ.ГГГГ ЧЧ:ММ (Бишкек).',
          );
        }
        await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
          ...flow,
          step: 'deliveryEndsAt',
          startsAt: startsAt.toISOString(),
        });
        return this.screen(
          update,
          '<b>Окончание встречи</b>\n\nВведите дату и время окончания в формате ДД.ММ.ГГГГ ЧЧ:ММ (Бишкек).',
          navigationKeyboard([], BOT_CALLBACKS.ADMIN_DELIVERY),
        );
      }
      if (
        flow?.step === 'deliveryEndsAt' &&
        typeof flow.deliveryId === 'string' &&
        typeof flow.expectedVersion === 'number' &&
        typeof flow.location === 'string' &&
        typeof flow.startsAt === 'string' &&
        this.deliveries !== undefined
      ) {
        const startsAt = new Date(flow.startsAt);
        const endsAt = this.parseBishkekDeadline(text);
        if (endsAt === null || endsAt <= startsAt) {
          return this.reply(
            update,
            'Окончание должно быть позже начала встречи.',
          );
        }
        await this.deliveries.createProposal(user, flow.deliveryId, {
          location: flow.location,
          startsAt,
          endsAt,
          expectedVersion: flow.expectedVersion,
        });
        await this.clearFlow(user.id);
        return this.showDeliveries(update, user);
      }
      if (
        flow?.step === 'deliveryIntakeDescription' &&
        typeof flow.deliveryId === 'string' &&
        typeof flow.expectedVersion === 'number'
      ) {
        if (text.length === 0 || [...text].length > 200) {
          return this.reply(
            update,
            'Описание должно содержать от 1 до 200 символов.',
          );
        }
        await this.setAdminFlow(user.id, BotSessionState.ADMIN_PRICING_INPUT, {
          ...flow,
          step: 'deliveryIntakeConfirm',
          description: text,
        });
        return this.screen(
          update,
          `<b>Подтвердить приём тетради?</b>\n\n${escapeHtml(text)}`,
          navigationKeyboard(
            [
              [
                {
                  text: '✅ Подтвердить приём',
                  callback_data: `d:ic:${flow.deliveryId}:${flow.expectedVersion}`,
                },
              ],
            ],
            BOT_CALLBACKS.ADMIN_DELIVERY,
          ),
        );
      }
      if (flow !== null && String(flow.step).startsWith('catalog')) {
        const response = await this.handleCatalogCreateText(
          update,
          user,
          flow,
          text,
        );
        if (response !== null) return response;
      }
      if (
        flow?.step === 'pricingRule' &&
        typeof flow.draftId === 'string' &&
        typeof flow.kind === 'string' &&
        typeof flow.key === 'string'
      ) {
        const kind = flow.kind as PricingRuleKind;
        const coefficientValue = text.replace(',', '.');
        const value =
          kind === 'handwriting' ? coefficientValue : normalizeSurcharge(text);
        const valid =
          kind === 'handwriting'
            ? /^(?:1|[2-9]\d{0,7}|1\d{1,7})(?:\.\d{1,4})?$/u.test(
                coefficientValue,
              )
            : value !== null;
        if (!valid) {
          return this.screen(
            update,
            kind === 'handwriting'
              ? '<b>⚠️ Некорректный коэффициент</b>\n\nВведите число не меньше 1 и не более четырёх знаков после запятой.'
              : '<b>⚠️ Некорректная сумма</b>\n\nВведите неотрицательную сумму с точностью до двух знаков.',
            navigationKeyboard([], `admin:pricing:rules:${flow.kind}`),
          );
        }
        await this.updatePricingRule(user, flow.draftId, kind, flow.key, value);
        await this.clearFlow(user.id);
        return this.showPricingRules(update, kind);
      }
      if (
        flow?.step === 'urgencyCoefficient' &&
        typeof flow.draftId === 'string' &&
        this.pricingConfiguration !== undefined
      ) {
        const coefficient = text.replace(',', '.');
        if (!/^(?:1|[2-9]\d{0,7}|1\d{1,7})(?:\.\d{1,4})?$/u.test(coefficient)) {
          return this.screen(
            update,
            '<b>⚠️ Некорректный коэффициент</b>\n\nВведите число не меньше 1 и не более четырёх знаков после запятой.',
            navigationKeyboard([], BOT_CALLBACKS.ADMIN_PRICING_DRAFT),
          );
        }
        await this.pricingConfiguration.setUrgencyCoefficient(
          user,
          flow.draftId,
          'EXPRESS',
          coefficient,
        );
        await this.clearFlow(user.id);
        return this.showPricingDraft(update, user);
      }
      const minutes = Number(text);
      if (
        flow?.step !== 'validity' ||
        typeof flow.draftId !== 'string' ||
        !Number.isSafeInteger(minutes) ||
        minutes < 1 ||
        minutes > 43_200
      ) {
        return this.screen(
          update,
          '<b>⚠️ Некорректный срок</b>\n\nВведите целое число от 1 до 43200, например <code>1440</code>.',
          navigationKeyboard([], BOT_CALLBACKS.ADMIN_PRICING_DRAFT),
        );
      }
      await this.pricingConfiguration?.setQuoteValidityMinutes(
        user,
        flow.draftId,
        minutes,
      );
      await this.clearFlow(user.id);
      return this.showPricingDraft(update, user);
    }
    const data = this.tariffWizardData(session.flowData);
    if (data.step === 'name') {
      if ([...text].length < 1 || [...text].length > 100) {
        return this.invalidTariffInput(
          update,
          'Название должно содержать от 1 до 100 символов.',
        );
      }
      const next: TariffWizardData = {
        ...data,
        step: 'description',
        displayName: text,
      };
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_TARIFF_WIZARD,
        next,
      );
      return this.tariffDescriptionScreen(update, next);
    }
    if (data.step === 'description') {
      if ([...text].length < 1 || [...text].length > 1000) {
        return this.invalidTariffInput(
          update,
          'Описание должно содержать от 1 до 1000 символов.',
        );
      }
      const next: TariffWizardData = {
        ...data,
        step: 'price',
        description: text,
      };
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_TARIFF_WIZARD,
        next,
      );
      return this.tariffPriceScreen(update, next);
    }
    if (data.step === 'price') {
      const price = text.replace(',', '.');
      if (
        !/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/u.test(price) ||
        Number(price) <= 0
      ) {
        return this.invalidTariffInput(
          update,
          'Цена должна быть больше нуля и иметь не более двух знаков после запятой.',
        );
      }
      const next = {
        ...data,
        step: 'drawings',
        pricePerPageKgs: price,
      } satisfies TariffWizardData;
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_TARIFF_WIZARD,
        next,
      );
      return this.tariffDrawingsScreen(update, next);
    }
    if (data.step === 'drawingCount') {
      const count = Number(text);
      if (!Number.isSafeInteger(count) || count < 1 || count > 10_000) {
        return this.invalidTariffInput(
          update,
          'Количество должно быть целым числом от 1 до 10000.',
        );
      }
      await this.setAdminFlow(user.id, BotSessionState.ADMIN_TARIFF_WIZARD, {
        ...data,
        step: 'validFrom',
        includedDrawingCount: count,
      } satisfies TariffWizardData);
      return this.tariffValidFromScreen(update, data);
    }
    if (data.step === 'validFrom') {
      const validFrom = this.parseBishkekDeadline(text);
      if (validFrom === null) {
        return this.invalidTariffInput(
          update,
          'Введите будущую существующую дату в формате ДД.ММ.ГГГГ ЧЧ:ММ по времени Бишкека.',
        );
      }
      return this.showTariffPreview(update, user.id, {
        ...data,
        validFrom: validFrom.toISOString(),
      });
    }
    if (data.step === 'reschedule') {
      const validFrom = this.parseBishkekDeadline(text);
      if (validFrom === null) {
        return this.invalidTariffInput(
          update,
          'Введите будущую существующую дату в формате ДД.ММ.ГГГГ ЧЧ:ММ по времени Бишкека.',
        );
      }
      const previousDate = new Date(data.validFrom ?? '');
      const preview: TariffWizardData = {
        ...data,
        step: 'reschedulePreview',
        validFrom: validFrom.toISOString(),
      };
      await this.setAdminFlow(
        user.id,
        BotSessionState.ADMIN_TARIFF_WIZARD,
        preview,
      );
      return this.screen(
        update,
        `<b>Подтвердите смену даты</b>\n\nБыло: ${formatBishkekDate(previousDate)}\nСтанет: ${formatBishkekDate(validFrom)}\n\nПеред изменением сервер повторно проверит, что будущая версия не опубликована и не использована в заказах или расчётах. Граница предыдущей версии будет обновлена транзакционно.`,
        navigationKeyboard(
          [
            [
              {
                text: '✅ Сменить дату',
                callback_data: 'admin:tariff:date:confirm',
              },
            ],
          ],
          data.tariffId === undefined
            ? BOT_CALLBACKS.ADMIN_TARIFFS
            : `admin:tariff:view:${data.tariffId}`,
        ),
      );
    }
    return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
  }

  private invalidTariffInput(
    update: ParsedBotUpdate,
    message: string,
  ): BotResponse {
    return this.screen(
      update,
      `<b>⚠️ Проверьте значение</b>\n\n${message}\n\nДанные предыдущих шагов сохранены.`,
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_TARIFFS),
    );
  }

  private async chooseUrgency(
    update: ParsedBotUpdate,
    user: User,
    urgency: OrderUrgency,
  ): Promise<BotResponse> {
    if (this.orders === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const session = await this.getSession(user.id);
    const orderId =
      session?.orderId ??
      (await this.orders.findActiveDraft(user.id))?.id ??
      null;
    if (orderId === null) {
      return {
        ...(await this.startOrder(update, user)),
        presentation: 'new-screen',
      };
    }
    const summary = await this.orders.getSummary(user, orderId);
    if (
      (summary.status !== 'CREATED' && summary.status !== 'CONFIGURING') ||
      summary.requestedDeadline === null
    ) {
      // Nothing to apply the urgency to: show the step the DB is really at.
      return {
        ...(await this.resolveOrderStep(update, user, orderId, summary)),
        presentation: 'new-screen',
      };
    }
    // Re-pressing the same urgency must not invalidate the held reservation
    // or the offered quote (configure() always bumps the order version).
    if (summary.urgency !== urgency) {
      await this.orders.configure(
        user,
        orderId,
        { urgency },
        `tg:${update.updateId.toString()}:urgency`,
      );
    }
    if (
      session?.state === BotSessionState.AWAITING_URGENCY &&
      session.orderId === orderId
    ) {
      return this.priceOrder(
        update,
        user,
        orderId,
        this.orderFlowData(session.flowData),
      );
    }
    // Session drifted (expired, overwritten, other state): rebuild it from DB.
    return this.resolveOrderStep(update, user, orderId);
  }

  /** Resolver steps 9-10: show the offered quote or reserve capacity and price. */
  private async priceOrder(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    flow: OrderFlowData,
  ): Promise<BotResponse> {
    const quote = await this.findOfferedQuote(user, orderId);
    if (quote !== null) {
      return this.quoteResponse(update, user, orderId, flow, quote);
    }
    return this.reserveCapacityAndContinue(update, user, orderId, flow);
  }

  private async findOfferedQuote(user: User, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      select: { version: true },
    });
    if (order === null) return null;
    return this.prisma.priceQuote.findFirst({
      where: {
        orderId,
        orderVersion: order.version,
        status: 'OFFERED',
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async reserveCapacityAndContinue(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    flow: OrderFlowData,
  ): Promise<BotResponse> {
    if (this.capacity === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const result = await this.capacity.reserve(user, orderId);
    if (result.reservation !== null) {
      return this.createQuoteResponse(update, user, orderId, flow);
    }
    if (
      result.estimate.status === 'INFEASIBLE' &&
      result.estimate.earliestFeasibleCompletion !== null
    ) {
      const deadline = new Date(result.estimate.earliestFeasibleCompletion);
      return this.screen(
        update,
        `<b>Выбранный срок недостижим</b>\n\nБлижайшее доступное время: ${formatBishkekDate(deadline)}. Оплата не откроется, пока срок не будет подтверждён.`,
        navigationKeyboard([
          [
            {
              text: `Выбрать ${formatBishkekDate(deadline)}`,
              callback_data: `order:deadline:${orderId}:${deadline.getTime()}`,
            },
          ],
          [
            {
              text: '📅 Указать другую дату',
              callback_data: BOT_CALLBACKS.ORDER_BACK_DEADLINE,
            },
          ],
        ]),
      );
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_CAPACITY_REVIEW,
      orderId,
      undefined,
      flow,
    );
    return this.screen(
      update,
      '<b>Проверяем срок вручную</b>\n\nЗаказ сохранён. Администратор проверит загрузку и предложит подтверждённый вариант; до решения оплата недоступна.',
      navigationKeyboard([
        [
          {
            text: '🔄 Проверить решение',
            callback_data: BOT_CALLBACKS.ORDER_STATUS,
          },
        ],
        [{ text: '📞 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }],
      ]),
    );
  }

  private async acceptSuggestedDeadline(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    timestamp: number,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      orderId === '' ||
      !Number.isSafeInteger(timestamp) ||
      timestamp <= Date.now() ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.orders.configure(
      user,
      orderId,
      { requestedDeadline: new Date(timestamp) },
      `tg:${update.updateId.toString()}:suggested-deadline`,
    );
    const flow =
      session?.orderId === orderId
        ? this.orderFlowData(session.flowData)
        : this.orderFlowData(null);
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_DEADLINE,
      orderId,
      undefined,
      flow,
    );
    return this.reserveCapacityAndContinue(update, user, orderId, flow);
  }

  private async chooseMedia(
    update: ParsedBotUpdate,
    user: User,
    mediaTypeId: string,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_MEDIA ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    }
    const media = (
      (await this.catalogQuery?.listPricedMediaTypes()) ?? []
    ).find((item) => item.id === mediaTypeId && item.kind !== null);
    if (media === undefined) {
      return this.acknowledge(update, 'Этот носитель сейчас недоступен.');
    }
    await this.orders.selectMedia(
      user,
      session.orderId,
      media.id,
      `tg:${update.updateId.toString()}:media`,
    );
    return this.continueAfterChoice(
      update,
      user,
      session.orderId,
      media.kind === OrderMediaType.CLIENT_NOTEBOOK
        ? 'Для этого варианта потребуется передать носитель до запуска производства. Бот отдельно согласует время и место.'
        : null,
    );
  }

  /**
   * The next step after the media or the handwriting was chosen. With an
   * analysed document the preview is sent again: the same file now looks
   * different (another format or another hand).
   */
  private async continueAfterChoice(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    notice: string | null,
  ): Promise<BotResponse> {
    const summary = await this.orders?.getSummary(user, orderId);
    const response = await this.resolveOrderStep(
      update,
      user,
      orderId,
      summary,
    );
    const screen =
      notice === null || response.text === undefined
        ? response
        : { ...response, text: `${notice}\n\n${response.text}` };
    if (
      summary?.analysisStatus !== 'COMPLETED' ||
      summary.handwritingProfileId === null
    ) {
      return screen;
    }
    const photo = await this.orderPreviewPhoto(orderId);
    return photo === null
      ? screen
      : { ...screen, photo, presentation: 'new-screen' };
  }

  private async showHandwritingSelection(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    flow: OrderFlowData,
  ): Promise<BotResponse> {
    const profiles =
      (await this.catalogQuery?.listPricedHandwritingProfiles(user)) ?? [];
    if (profiles.length === 0) {
      return this.screen(
        update,
        '<b>✍️ Шрифт пока недоступен</b>\n\nВ каталоге нет готового шрифта с проверенным asset и опубликованной ценой. Заказ сохранён — попробуйте позже или обратитесь в поддержку.',
        navigationKeyboard([
          [
            {
              text: '📞 Поддержка',
              callback_data: BOT_CALLBACKS.SUPPORT,
            },
          ],
        ]),
      );
    }
    const analysis = await this.prisma.documentAnalysis.findFirst({
      where: {
        orderId,
        status: 'COMPLETED',
        orderFile: { isCurrent: true },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, contentSummary: true },
    });
    // the handwriting is chosen before the document: no analysis yet
    const summary = this.record(analysis?.contentSummary);
    const categories = Array.isArray(summary?.contentCategories)
      ? summary.contentCategories.filter(
          (category): category is ContentCategory =>
            Object.values(ContentCategory).includes(
              category as ContentCategory,
            ),
        )
      : [];
    const nextFlow: OrderFlowData = {
      ...flow,
      ...(analysis === null
        ? {}
        : { analysisId: analysis.id, categories, categoryIndex: 0 }),
    };
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_HANDWRITING,
      orderId,
      undefined,
      nextFlow,
    );
    return this.screen(
      update,
      [
        '<b>Оформление · выбор шрифта</b>',
        '',
        '<b>Системные шрифты</b> — Inter, затем Montserrat.',
        '<b>Мои шрифты</b> — готовые и уже отправленные на ручную подготовку.',
        '',
        analysis === null
          ? 'Дальше пришлёшь DOCX — и увидишь свою работу этим почерком на выбранном листе.'
          : 'После выбора пришлём предпросмотр твоей работы этим почерком.',
      ].join('\n'),
      navigationKeyboard(
        [
          ...profiles.map((profile) => [
            {
              text: `${profile.ownerId === null ? '✍️' : '👤'} ${profile.name}${profile.status === HandwritingProfileStatus.ACTIVE ? '' : ' · готовится'} · ×${profile.coefficient.replace('.', ',')}${profile.setupPriceKgs === undefined ? '' : profile.setupAlreadyPaid ? ' · подготовка оплачена' : ` · подготовка ${surchargeLabel(profile.setupPriceKgs)}`}`,
              callback_data: `order:h:${profile.id}`,
            },
          ]),
          [
            {
              text: '✖️ Отменить',
              callback_data: BOT_CALLBACKS.ORDER_CANCEL,
            },
          ],
        ],
        BOT_CALLBACKS.ORDER_BACK_MEDIA,
      ),
    );
  }

  private async chooseHandwriting(
    update: ParsedBotUpdate,
    user: User,
    handwritingProfileId: string,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_HANDWRITING ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.orders.selectHandwriting(
      user,
      session.orderId,
      handwritingProfileId,
      `tg:${update.updateId.toString()}:handwriting`,
    );
    const profiles =
      (await this.catalogQuery?.listPricedHandwritingProfiles(user)) ?? [];
    const selected = profiles.find(
      (profile) => profile.id === handwritingProfileId,
    );
    // the style follows the handwriting: joined letters always write «пропись»
    const pending =
      selected?.type === HandwritingProfileType.CUSTOM &&
      selected.status !== HandwritingProfileStatus.ACTIVE;
    return this.continueAfterChoice(
      update,
      user,
      session.orderId,
      pending
        ? '<b>⏳ Сначала подготовим ваш шрифт</b>\nЗаказ можно оформить и оплатить, но производство начнётся только после проверки шрифта. Окончательный срок подтверждается после готовности.'
        : null,
    );
  }

  private async chooseWritingStyle(
    update: ParsedBotUpdate,
    user: User,
    writingStyle: WritingStyle,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_HANDWRITING ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    // the buttons are no longer shown: the style follows the handwriting, so a
    // tap on an old screen only moves the order on to the next step
    void writingStyle;
    return this.resolveOrderStep(update, user, session.orderId);
  }

  private async showToolSelection(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    flow: OrderFlowData,
  ): Promise<BotResponse> {
    const categories = flow.categories ?? [];
    const index = flow.categoryIndex ?? 0;
    if (index >= categories.length) {
      const summary = await this.orders?.getSummary(user, orderId);
      if (summary?.requestedDeadline === null) {
        await this.setSession(
          user.id,
          BotSessionState.AWAITING_DEADLINE,
          orderId,
          undefined,
          flow,
        );
        return this.deadlineResponse(update);
      }
      if (summary?.urgency === null) {
        await this.setSession(
          user.id,
          BotSessionState.AWAITING_URGENCY,
          orderId,
          undefined,
          flow,
        );
        return this.urgencyResponse(update);
      }
      return this.priceOrder(update, user, orderId, flow);
    }
    const category = categories[index];
    const tools =
      category === undefined
        ? []
        : ((await this.catalogQuery?.listPricedTools(category)) ?? []);
    if (tools.length === 0) {
      return this.screen(
        update,
        '<b>🖊 Инструменты пока недоступны</b>\n\nЗаказ сохранён, но в каталоге нет активных ручек или карандашей. Попробуйте позже.',
        navigationKeyboard(),
      );
    }
    return this.screen(
      update,
      `<b>Оформление · инструменты ${index + 1}/${categories.length}</b>\n\n<b>${TOOL_CATEGORY_LABELS[category!]}</b>\nВыбери доступный инструмент. Доплата применяется только к категориям, реально найденным в DOCX.`,
      navigationKeyboard([
        ...tools.map((tool) => [
          {
            text: `${tool.displayName} · ${surchargeLabel(tool.priceKgs)}`,
            callback_data: `order:tool:${tool.id}`,
          },
        ]),
        [
          {
            text: '✖️ Отменить',
            callback_data: BOT_CALLBACKS.ORDER_CANCEL,
          },
        ],
      ]),
    );
  }

  private async chooseTool(
    update: ParsedBotUpdate,
    user: User,
    toolId: string,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_TOOL ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const flow = this.orderFlowData(session.flowData);
    const index = flow.categoryIndex ?? 0;
    const category = flow.categories?.[index];
    if (flow.analysisId === undefined || category === undefined) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const tools = (await this.catalogQuery?.listPricedTools(category)) ?? [];
    if (!tools.some((tool) => tool.id === toolId)) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.orders.selectTool(
      user,
      session.orderId,
      { analysisId: flow.analysisId, category, toolId },
      `tg:${update.updateId.toString()}:tool:${category}`,
    );
    const nextFlow = { ...flow, categoryIndex: index + 1 };
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_TOOL,
      session.orderId,
      undefined,
      nextFlow,
    );
    return this.showToolSelection(update, user, session.orderId, nextFlow);
  }

  private async createQuoteResponse(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    flow: OrderFlowData,
  ): Promise<BotResponse> {
    if (this.pricingApplication === undefined) {
      return this.reply(update, BOT_MESSAGES.TEMPORARY_ERROR);
    }
    const quote = await this.pricingApplication.createQuote(user, orderId);
    return this.quoteResponse(update, user, orderId, flow, quote);
  }

  private async quoteResponse(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    flow: OrderFlowData,
    quote: {
      breakdown: unknown;
      totalKgs: Prisma.Decimal;
      expiresAt: Date;
    },
  ): Promise<BotResponse> {
    const breakdown = this.record(quote.breakdown);
    const lineItems = Array.isArray(breakdown?.lineItems)
      ? breakdown.lineItems
          .map((item) => this.record(item))
          .filter((item): item is Record<string, unknown> => item !== null)
      : [];
    const lines = lineItems.map((item) => {
      const label =
        typeof item.explanation === 'string' ? item.explanation : 'Позиция';
      const amount =
        typeof item.amountAfterKgs === 'string' ? item.amountAfterKgs : '0.00';
      return `• ${escapeHtml(label)}: ${formatKgs(amount)}`;
    });
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_QUOTE_CONFIRMATION,
      orderId,
      undefined,
      flow,
    );
    return this.screen(
      update,
      [
        '<b>🧾 Твой заказ</b>',
        '',
        ...lines,
        '',
        `<b>Итого: ${formatKgs(quote.totalKgs)}</b>`,
        `Расчёт действует до ${formatBishkekDate(quote.expiresAt)}. После подтверждения параметры фиксируются.`,
      ].join('\n'),
      navigationKeyboard([
        [
          {
            text: '✅ Подтвердить заказ',
            callback_data: BOT_CALLBACKS.ORDER_QUOTE_CONFIRM,
          },
        ],
        [
          {
            text: '✖️ Отменить',
            callback_data: BOT_CALLBACKS.ORDER_CANCEL,
          },
        ],
      ]),
    );
  }

  private async confirmQuote(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_QUOTE_CONFIRMATION ||
      session.orderId === null ||
      this.invoices === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const quote = await this.prisma.priceQuote.findFirst({
      where: {
        orderId: session.orderId,
        order: { userId: user.id },
        status: 'OFFERED',
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (quote === null)
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    const invoice = await this.invoices.acceptQuote(user, quote.publicId);
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_PAYMENT_METHOD,
      session.orderId,
      undefined,
      this.orderFlowData(session.flowData),
    );
    return this.paymentMethodScreen(update, user, invoice);
  }

  private async handleDocument(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      update.action.kind === 'document' &&
      /^\/plotter_profile(?:@\w+)?(?:\s|$)/u.test(update.action.caption ?? '')
    ) {
      return this.uploadPlotterProfile(update, user);
    }
    const session = await this.getSession(user.id);
    if (
      (session?.state === BotSessionState.ADMIN_HANDWRITING_TTF_UPLOAD ||
        session?.state === BotSessionState.ADMIN_HANDWRITING_ASSET_UPLOAD) &&
      update.action.kind === 'document'
    ) {
      if (
        !(await this.adminGuard.canActivate(user.telegramId)) ||
        this.customHandwriting === undefined ||
        this.telegramFiles === undefined
      ) {
        return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
      }
      const flow = this.record(session.flowData);
      if (typeof flow?.profileId !== 'string') {
        return this.reply(update, BOT_MESSAGES.STALE_SCREEN);
      }
      const stream = await this.telegramFiles.download(update.action.fileId);
      if (session.state === BotSessionState.ADMIN_HANDWRITING_TTF_UPLOAD) {
        const result = await this.customHandwriting.acceptTtf(
          user,
          flow.profileId,
          {
            originalName: update.action.fileName,
            declaredMimeType: update.action.mimeType,
            declaredSize: update.action.fileSize,
            stream,
          },
        );
        await this.clearSession(user.id);
        return this.screen(
          update,
          [
            '<b>✅ TTF сохранён</b>',
            '',
            `Версия: ${result.version}.`,
            result.missingGlyphs.length === 0
              ? 'Покрытие символов прошло проверку. Профиль ожидает проверенный stroke asset и аппаратный образец.'
              : `Не хватает символов: ${result.missingGlyphs.slice(0, 12).map(escapeHtml).join(', ')}${result.missingGlyphs.length > 12 ? ` и ещё ${result.missingGlyphs.length - 12}` : ''}.`,
          ].join('\n'),
          navigationKeyboard([], `admin:catalog:handwriting:${flow.profileId}`),
        );
      }
      await this.customHandwriting.acceptEngineeringAsset(
        user,
        flow.profileId,
        {
          originalName: update.action.fileName,
          declaredMimeType: update.action.mimeType,
          declaredSize: update.action.fileSize,
          stream,
        },
      );
      await this.clearSession(user.id);
      return this.screen(
        update,
        '<b>✅ Шрифт проверен и активирован</b>\n\nОжидавшие его оплаченные заказы разблокированы. Производство и плоттер не запускаются автоматически.',
        navigationKeyboard([], `admin:catalog:handwriting:${flow.profileId}`),
      );
    }
    if (
      session?.state === BotSessionState.CUSTOM_HANDWRITING_WIZARD &&
      update.action.kind === 'document'
    ) {
      const flow = this.record(session.flowData);
      if (
        (flow?.step !== 'upload' && flow?.step !== 'template') ||
        typeof flow.profileId !== 'string' ||
        this.customHandwriting === undefined ||
        this.telegramFiles === undefined
      ) {
        return this.reply(update, BOT_MESSAGES.STALE_SCREEN);
      }
      const profile = await this.customHandwriting.getOwn(user, flow.profileId);
      if (profile.preparation?.templateSentAt == null) {
        // A PDF without a sent template is not accepted: send it, back to 2/5.
        return this.sendHandwritingTemplate(
          update,
          user,
          profile.id,
          'Сначала заполни свой персональный шаблон — отправляем его.',
        );
      }
      const paid = profile.preparation.paidAt !== null;
      const setupPriceKgs = paid
        ? null
        : await this.customHandwriting.setupPrice(profile.id);
      if (!paid && setupPriceKgs === null) {
        await this.clearSession(user.id);
        return this.handwritingSetupUnavailableScreen(update);
      }
      const stream = await this.telegramFiles.download(update.action.fileId);
      const result = await this.customHandwriting.acceptSamples(
        user,
        profile.id,
        {
          originalName: update.action.fileName,
          declaredMimeType: update.action.mimeType,
          declaredSize: update.action.fileSize,
          stream,
        },
      );
      await this.clearSession(user.id);
      if (result.status === HandwritingPreparationStatus.AWAITING_PAYMENT) {
        return this.screen(
          update,
          this.handwritingAwaitingPaymentText(profile.name, setupPriceKgs),
          navigationKeyboard([
            [
              {
                text: '🛒 Оформить заказ с этим шрифтом',
                callback_data: BOT_CALLBACKS.NEW_ORDER,
              },
            ],
            [
              {
                text: '✍️ Мои шрифты',
                callback_data: BOT_CALLBACKS.MY_HANDWRITINGS,
              },
            ],
          ]),
        );
      }
      return this.screen(
        update,
        [
          '<b>✅ PDF получен</b>',
          '',
          `Страниц: ${result.pageCount}. Шаблон: ${escapeHtml(result.templateVersion)}.`,
          '',
          result.status === HandwritingPreparationStatus.PENDING
            ? '⏳ Оплата подготовки уже подтверждена — создаём шрифт и пришлём превью.'
            : 'Проверяем шаблон: страницы, контрольные метки и QR-код. Это займёт пару минут — результат придёт сообщением.',
        ].join('\n'),
        navigationKeyboard([], BOT_CALLBACKS.MY_HANDWRITINGS),
      );
    }
    if (
      session?.state === BotSessionState.AWAITING_PAYMENT_EVIDENCE &&
      session.orderId !== null &&
      update.action.kind === 'document'
    ) {
      return this.handlePaymentEvidenceFile(update, user, session);
    }
    if (session !== null && PAYMENT_CONFIG_STATES.has(session.state)) {
      return this.reply(
        update,
        'Сейчас ожидается текстовое сообщение. Отправьте значение текстом или нажмите «Отмена».',
      );
    }
    if (
      session?.state !== BotSessionState.AWAITING_DOCUMENT ||
      session.orderId === null ||
      this.documents === undefined ||
      this.telegramFiles === undefined ||
      update.action.kind !== 'document'
    ) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    if (
      update.action.fileSize <= 0 ||
      update.action.fileSize > this.documentMaxSize
    ) {
      return this.reply(update, 'Файл превышает допустимый размер.');
    }
    if (!update.action.fileName.toLowerCase().endsWith('.docx')) {
      return this.reply(update, 'Поддерживается только формат DOCX.');
    }
    const claimed = await this.prisma.botSession.updateMany({
      where: {
        userId: user.id,
        state: BotSessionState.AWAITING_DOCUMENT,
        version: session.version,
      },
      data: {
        state: BotSessionState.UPLOADING_DOCUMENT,
        version: { increment: 1 },
      },
    });
    if (claimed.count !== 1) {
      return this.reply(
        update,
        'Другой файл уже загружается. Дождитесь завершения.',
      );
    }
    try {
      const stream = await this.telegramFiles.download(update.action.fileId);
      await this.documents.acceptDocument(
        user,
        session.orderId,
        {
          originalName: update.action.fileName,
          declaredMimeType: update.action.mimeType,
          declaredSize: update.action.fileSize,
          stream,
        },
        `tg:${update.updateId.toString()}:document`,
      );
    } finally {
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_DOCUMENT,
        session.orderId,
        undefined,
        this.orderFlowData(session.flowData),
      );
    }
    return this.screen(
      update,
      `<b>Оформление · анализ документа</b>\n\n${BOT_MESSAGES.ORDER_ANALYZING}`,
      navigationKeyboard([
        [
          {
            text: '🔄 Проверить статус',
            callback_data: BOT_CALLBACKS.ORDER_STATUS,
          },
        ],
        [
          {
            text: '✖️ Отменить',
            callback_data: BOT_CALLBACKS.ORDER_CANCEL,
          },
        ],
      ]),
    );
  }

  private async showOrderStatus(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    const order =
      session?.orderId === null || session?.orderId === undefined
        ? await this.orders?.findActiveDraft(user.id)
        : null;
    const orderId = session?.orderId ?? order?.id;
    if (orderId === undefined || this.orders === undefined) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    return this.resolveOrderStep(update, user, orderId);
  }

  /**
   * Single "next step" resolver (D4). The step is derived from DB facts only;
   * the session (state + flowData) is rebuilt here and old flowData is never
   * trusted. Order: tariff -> media -> handwriting -> DOCX -> analysis gates
   * -> tools -> deadline -> urgency -> offered quote -> reserve + quote.
   */
  private async resolveOrderStep(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    knownSummary?: OrderSummaryView,
  ): Promise<BotResponse> {
    if (this.orders === undefined) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    const summary =
      knownSummary ?? (await this.orders.getSummary(user, orderId));
    if (summary.status === 'AWAITING_PAYMENT') {
      const blocked = await this.blockPaymentWithoutAnalysis(
        update,
        user,
        orderId,
      );
      if (blocked !== null) return blocked;
      return this.resumePayment(update, user, orderId);
    }
    if (summary.status !== 'CREATED' && summary.status !== 'CONFIGURING') {
      return this.showOrderCard(update, user, orderId);
    }
    if (summary.tariffVersionId === null) {
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_TARIFF,
        orderId,
        undefined,
        {},
      );
      return this.showTariffSelection(update);
    }
    if (summary.mediaTypeId === null) {
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_MEDIA,
        orderId,
        undefined,
        {},
      );
      return this.mediaResponse(update);
    }
    if (summary.handwritingProfileId === null) {
      // before the document: its preview is written with this handwriting
      return this.showHandwritingSelection(update, user, orderId, {});
    }
    if (
      summary.fileName === null ||
      summary.analysisStatus === null ||
      summary.analysisStatus === 'PENDING' ||
      summary.analysisStatus === 'PROCESSING' ||
      summary.analysisStatus === 'FAILED'
    ) {
      // A (replacement) DOCX may be sent at these steps.
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_DOCUMENT,
        orderId,
        undefined,
        {},
      );
    }
    if (summary.fileName === null) {
      return this.documentUploadScreen(update);
    }
    if (
      summary.analysisStatus === 'PENDING' ||
      summary.analysisStatus === 'PROCESSING'
    ) {
      return this.screen(
        update,
        `<b>Документ анализируется</b>\n\n${BOT_MESSAGES.ORDER_ANALYZING}`,
        navigationKeyboard([
          [
            {
              text: '🔄 Проверить статус',
              callback_data: BOT_CALLBACKS.ORDER_STATUS,
            },
          ],
        ]),
      );
    }
    if (summary.analysisStatus === 'FAILED') {
      // One screen in place of the current one: the worker notification is
      // the only separate message about a failed analysis.
      return this.analysisFailedScreen(update, orderId, summary);
    }
    if (summary.analysisStatus === 'COMPLETED') {
      const analysis = await this.prisma.documentAnalysis.findFirst({
        where: {
          orderId,
          status: 'COMPLETED',
          orderFile: { isCurrent: true },
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          contentSummary: true,
          paperSizes: true,
          warnings: true,
          drawingAssessments: { select: { status: true } },
          toolSelections: { select: { category: true } },
        },
      });
      const content = this.record(analysis?.contentSummary);
      const paperSizes = Array.isArray(analysis?.paperSizes)
        ? analysis.paperSizes
            .map((paper) => this.record(paper)?.name)
            .filter((name): name is string => typeof name === 'string')
        : [];
      const warnings = blockingAnalysisWarnings(analysis?.warnings);
      const normalizedPapers = Array.isArray(analysis?.paperSizes)
        ? analysis.paperSizes
            .map((paper) => this.record(paper))
            .filter(
              (paper): paper is Record<string, unknown> =>
                paper?.normalized === true &&
                typeof paper.sourceWidthMm === 'number' &&
                typeof paper.sourceHeightMm === 'number',
            )
        : [];
      const normalizedNote =
        normalizedPapers.length === 0
          ? []
          : [
              '',
              `ℹ️ Размер страницы ${[
                ...new Set(
                  normalizedPapers.map((paper) =>
                    formatPaperSize({
                      width: paper.sourceWidthMm as number,
                      height: paper.sourceHeightMm as number,
                    }),
                  ),
                ),
              ].join(
                ', ',
              )} будет приведён к A4: текст разместится на листе A4.`,
            ];
      const text = [
        '<b>📄 Анализ документа</b>',
        '',
        `Файл: ${escapeHtml(summary.fileName ?? 'DOCX')}`,
        `Страниц: ${summary.pageCount ?? 0}`,
        `Формат: ${escapeHtml([...new Set(paperSizes)].join(', ') || 'не определён')}`,
        `Рисунков: ${typeof content?.embeddedImages === 'number' ? content.embeddedImages : 0}`,
        `Жирный текст: ${content?.bold === true ? 'есть' : 'нет'}`,
        `Цветной текст: ${typeof content?.textColors === 'number' && content.textColors > 0 ? 'есть' : 'нет'}`,
        `Подчёркивание: ${content?.underline === true ? 'есть' : 'нет'}`,
        `Заголовки: ${typeof content?.headings === 'number' && content.headings > 0 ? 'есть' : 'нет'}`,
        ...normalizedNote,
      ].join('\n');
      if (warnings.length > 0) {
        await this.setSession(
          user.id,
          BotSessionState.AWAITING_DOCUMENT,
          orderId,
          undefined,
          {},
        );
        return this.screen(
          update,
          `${text}\n\n<b>⚠️ Нужно исправить документ</b>\nАнализ обнаружил неподдерживаемое оформление: ${warnings.map(escapeHtml).join(', ')}. Удали отслеживаемые изменения или другие проблемные элементы и отправь исправленный DOCX.`,
          navigationKeyboard([
            [
              {
                text: '📎 Загрузить другой DOCX',
                callback_data: BOT_CALLBACKS.ORDER_REPLACE_DOCUMENT,
              },
            ],
            [
              {
                text: '📝 Как оформить Word',
                callback_data: BOT_CALLBACKS.WORD_GUIDE,
              },
            ],
            [
              {
                text: '✖️ Отменить',
                callback_data: BOT_CALLBACKS.ORDER_CANCEL,
              },
            ],
          ]),
        );
      }
      if (summary.hasA3 && !summary.a3Accepted) {
        await this.setSession(
          user.id,
          BotSessionState.AWAITING_A3_CONFIRMATION,
          orderId,
          undefined,
          {},
        );
        return this.screen(
          update,
          `${text}\n\n⚠️ ${BOT_MESSAGES.ORDER_A3_WARNING}`,
          navigationKeyboard([
            [
              {
                text: 'Принимаю риск A3',
                callback_data: BOT_CALLBACKS.ORDER_A3_ACCEPT,
              },
            ],
            [
              {
                text: '📎 Изменить документ',
                callback_data: BOT_CALLBACKS.ORDER_REPLACE_DOCUMENT,
              },
            ],
          ]),
        );
      }
      if (analysis === null) {
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
      }
      const drawingCount =
        typeof content?.embeddedImages === 'number' &&
        Number.isSafeInteger(content.embeddedImages)
          ? content.embeddedImages
          : 0;
      if (drawingCount > 0) {
        // pictures are recorded and counted by the tariff, nobody grades them
        await this.drawingAssessments?.ensureCandidates(orderId, analysis.id);
      }
      const categories = Array.isArray(content?.contentCategories)
        ? content.contentCategories.filter(
            (category): category is ContentCategory =>
              Object.values(ContentCategory).includes(
                category as ContentCategory,
              ),
          )
        : [];
      const flow: OrderFlowData = {
        analysisId: analysis.id,
        categories,
        categoryIndex: categories.findIndex(
          (category) =>
            !analysis.toolSelections.some(
              (selection) => selection.category === category,
            ),
        ),
      };
      if (flow.categoryIndex === -1) flow.categoryIndex = categories.length;
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_TOOL,
        orderId,
        undefined,
        flow,
      );
      const next = await this.showToolSelection(update, user, orderId, flow);
      // the first screen after the analysis: its summary and the way to look
      // at the work again or write it with another hand
      return categories.length === 0 || analysis.toolSelections.length > 0
        ? next
        : {
            ...next,
            text: `${text}\n\n${next.text ?? ''}`,
            keyboard: {
              inline_keyboard: [
                ...(this.orderPreview === undefined
                  ? []
                  : [
                      [
                        {
                          text: '👁 Пример страницы',
                          callback_data: `order:preview:${orderId}`,
                        },
                      ],
                    ]),
                [
                  {
                    text: '✍️ Другой почерк',
                    callback_data: BOT_CALLBACKS.ORDER_CHANGE_HANDWRITING,
                  },
                ],
                ...(next.keyboard?.inline_keyboard ?? []),
              ],
            },
          };
    }
    return this.reply(update, BOT_MESSAGES.ORDER_DOCUMENT);
  }

  private documentUploadScreen(update: ParsedBotUpdate): BotResponse {
    return this.screen(
      update,
      `<b>Оформление · документ</b>\n\n${BOT_MESSAGES.ORDER_DOCUMENT}\n\nПроверь оформление, поля и размер страницы. После загрузки бот проверит документ и пришлёт предпросмотр первой страницы выбранным почерком.`,
      navigationKeyboard(
        [
          [
            {
              text: '📝 Как оформить Word',
              callback_data: BOT_CALLBACKS.WORD_GUIDE,
            },
          ],
          [
            {
              text: '✖️ Отменить',
              callback_data: BOT_CALLBACKS.ORDER_CANCEL,
            },
          ],
        ],
        BOT_CALLBACKS.ORDER_CHANGE_HANDWRITING,
      ),
    );
  }

  /** Recovery action for ORDER_TARIFF_UNAVAILABLE: pick a published tariff again. */
  private async changeOrderTariff(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const draft = await this.orders?.findActiveDraft(user.id);
    if (
      draft === null ||
      draft === undefined ||
      draft.status === OrderStatus.AWAITING_PAYMENT
    ) {
      return this.recoverOrderFlow(update, user);
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_TARIFF,
      draft.id,
      undefined,
      {},
    );
    return this.showTariffSelection(update);
  }

  /** Recovery actions for unavailable handwriting / tools. */
  private async changeOrderSelection(
    update: ParsedBotUpdate,
    user: User,
    kind: 'handwriting' | 'tools',
  ): Promise<BotResponse> {
    const draft = await this.orders?.findActiveDraft(user.id);
    if (
      draft === null ||
      draft === undefined ||
      draft.status === OrderStatus.AWAITING_PAYMENT
    ) {
      return this.recoverOrderFlow(update, user);
    }
    if (kind === 'handwriting') {
      return this.showHandwritingSelection(update, user, draft.id, {});
    }
    const analysis = await this.prisma.documentAnalysis.findFirst({
      where: {
        orderId: draft.id,
        status: 'COMPLETED',
        orderFile: { isCurrent: true },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, contentSummary: true },
    });
    if (analysis === null) return this.resolveOrderStep(update, user, draft.id);
    const content = this.record(analysis.contentSummary);
    const categories = Array.isArray(content?.contentCategories)
      ? content.contentCategories.filter(
          (category): category is ContentCategory =>
            Object.values(ContentCategory).includes(
              category as ContentCategory,
            ),
        )
      : [];
    const flow: OrderFlowData = {
      analysisId: analysis.id,
      categories,
      categoryIndex: 0,
    };
    if (draft.handwritingProfileId === null) {
      return this.showHandwritingSelection(update, user, draft.id, flow);
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_TOOL,
      draft.id,
      undefined,
      flow,
    );
    return this.showToolSelection(update, user, draft.id, flow);
  }

  private async acceptA3(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_A3_CONFIRMATION ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    }
    const analysisId = await this.orders.getCurrentAnalysisId(
      user,
      session.orderId,
    );
    if (analysisId === null)
      return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    await this.orders.acceptA3Risk(
      user,
      session.orderId,
      analysisId,
      `tg:${update.updateId.toString()}:a3`,
    );
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_HANDWRITING,
      session.orderId,
      undefined,
      this.orderFlowData(session.flowData),
    );
    return this.showOrderStatus(update, user);
  }

  private async replaceDocument(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (session?.orderId === null || session?.orderId === undefined) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_DOCUMENT,
      session.orderId,
      undefined,
      this.orderFlowData(session.flowData),
    );
    return this.screen(
      update,
      `<b>Замена документа</b>\n\n${BOT_MESSAGES.ORDER_DOCUMENT}\n\nНовый файл заменит текущий DOCX и будет проанализирован заново.`,
      navigationKeyboard([
        [
          {
            text: '📝 Как оформить Word',
            callback_data: BOT_CALLBACKS.WORD_GUIDE,
          },
        ],
        [
          {
            text: '✖️ Отменить заказ',
            callback_data: BOT_CALLBACKS.ORDER_CANCEL,
          },
        ],
      ]),
    );
  }

  private async handleCancel(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.orders === undefined)
      return this.reply(update, BOT_MESSAGES.CANCEL);
    const currentSession = await this.getSession(user.id);
    if (
      currentSession?.state === BotSessionState.AWAITING_SUPPORT_MESSAGE ||
      currentSession?.state === BotSessionState.AWAITING_SUPPORT_REPLY ||
      currentSession?.state === BotSessionState.ADMIN_HANDWRITING_TTF_UPLOAD ||
      currentSession?.state === BotSessionState.ADMIN_HANDWRITING_ASSET_UPLOAD
    ) {
      await this.clearSession(user.id);
      return this.screen(
        update,
        BOT_MESSAGES.CANCEL,
        createMainMenu(user.role),
      );
    }
    const order = await this.orders?.findActiveDraft(user.id);
    if (order === null || order === undefined) {
      await this.clearSession(user.id);
      return this.reply(update, BOT_MESSAGES.CANCEL);
    }
    const summary = await this.orders?.getSummary(user, order.id);
    if (summary?.fileName !== null && summary?.fileName !== undefined) {
      const current = await this.getSession(user.id);
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_CANCEL_CONFIRMATION,
        order.id,
        current?.state ?? BotSessionState.AWAITING_DOCUMENT,
        this.orderFlowData(current?.flowData),
      );
      return this.screen(
        update,
        `<b>✖️ Отменить черновик?</b>\n\n${BOT_MESSAGES.ORDER_CANCEL_CONFIRM}`,
        navigationKeyboard([
          [
            {
              text: 'Отменить заказ',
              callback_data: BOT_CALLBACKS.ORDER_CANCEL_CONFIRM,
            },
            {
              text: 'Оставить',
              callback_data: BOT_CALLBACKS.ORDER_CANCEL_KEEP,
            },
          ],
        ]),
      );
    }
    await this.orders?.cancel(
      user,
      order.id,
      `tg:${update.updateId.toString()}:cancel`,
    );
    await this.clearSession(user.id);
    return this.screen(
      update,
      BOT_MESSAGES.ORDER_CANCELLED,
      navigationKeyboard(),
    );
  }

  private async confirmCancel(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_CANCEL_CONFIRMATION ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    }
    await this.orders.cancel(
      user,
      session.orderId,
      `tg:${update.updateId.toString()}:cancel`,
    );
    await this.clearSession(user.id);
    return this.screen(
      update,
      BOT_MESSAGES.ORDER_CANCELLED,
      navigationKeyboard(),
    );
  }

  private parseBishkekDeadline(value: string): Date | null {
    const match = /^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})$/u.exec(
      value.trim(),
    );
    if (match === null) return null;
    const [, day, month, year, hour, minute] = match;
    const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:00+06:00`);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())
      return null;
    const local = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Bishkek',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const parts = Object.fromEntries(
      local.map((part) => [part.type, part.value]),
    );
    if (
      parts.day !== day ||
      parts.month !== month ||
      parts.year !== year ||
      parts.hour !== hour ||
      parts.minute !== minute
    ) {
      return null;
    }
    return date;
  }

  // ─── Client payment flow ────────────────────────────────────────────────

  private hasAcceptedPaymentTerms(user: User): boolean {
    return user.paymentTermsVersion === PAYMENT_TERMS_VERSION;
  }

  /** Read on every screen: an admin change is visible without a restart. */
  private async availablePaymentMethods(): Promise<PaymentMethod[]> {
    if (this.paymentConfigs === undefined) return [];
    return this.paymentConfigs.getAvailableMethods();
  }

  private async paymentMethodResponse(
    update: ParsedBotUpdate,
    invoice: { amountKgs: Prisma.Decimal; publicId: string; orderId?: string },
    notice?: string,
    user?: User,
  ): Promise<BotResponse> {
    const methods = await this.availablePaymentMethods();
    const lines = ['<b>💳 Оплата заказа</b>', ''];
    if (notice !== undefined) lines.push(`⚠️ ${notice}`, '');
    lines.push(
      `Сумма: <b>${formatKgs(invoice.amountKgs)}</b>`,
      `Номер счёта: <code>${escapeHtml(invoice.publicId)}</code>`,
      '',
      methods.length === 0
        ? BOT_MESSAGES.PAYMENT_NO_METHODS
        : 'Выбери способ оплаты.',
    );
    const rows: BotInlineKeyboard['inline_keyboard'] = [];
    if (methods.includes(PaymentMethod.BANK_CARD)) {
      rows.push([
        {
          text: '💳 Банковская карта',
          callback_data: BOT_CALLBACKS.ORDER_PAYMENT_BANK,
        },
      ]);
    }
    if (methods.includes(PaymentMethod.USDT_TRC20)) {
      rows.push([
        {
          text: '₮ USDT TRC20',
          callback_data: BOT_CALLBACKS.ORDER_PAYMENT_USDT,
        },
      ]);
    }
    if (methods.length === 0) {
      rows.push([
        { text: '📞 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT },
      ]);
    }
    rows.push([
      { text: '📜 Правила оплаты', callback_data: BOT_CALLBACKS.PAYMENT_RULES },
    ]);
    rows.push(...this.adminFreeRows(user, invoice.orderId));
    return this.screen(update, lines.join('\n'), navigationKeyboard(rows));
  }

  /** «Без оплаты» for an administrator's own order (test / internal). */
  private adminFreeRows(
    user: User | undefined,
    orderId: string | undefined,
  ): BotInlineKeyboard['inline_keyboard'] {
    if (
      user === undefined ||
      orderId === undefined ||
      user.role !== UserRole.ADMIN ||
      this.paymentReview === undefined
    ) {
      return [];
    }
    return [
      [
        {
          text: '🛠 Без оплаты → сразу в работу (админ)',
          callback_data: `order:free:${orderId}`,
        },
      ],
    ];
  }

  /** Second step: what «без оплаты» does, before anything changes. */
  private async askAdminFreeOrder(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    if (!(await this.adminGuard.canActivate(user.telegramId))) {
      return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      select: { publicId: true, status: true },
    });
    if (order === null || order.status !== OrderStatus.AWAITING_PAYMENT) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    return this.screen(
      update,
      [
        '<b>🛠 Заказ без оплаты</b>',
        '',
        `Заказ: <code>${escapeHtml(order.publicId)}</code>`,
        '',
        'Счёт закроется без перевода (с отметкой в журнале администратора), заказ станет оплаченным и сразу уйдёт в производство: задание и компиляция запустятся автоматически, как после обычной оплаты.',
        '',
        'Доступно только для твоих собственных заказов.',
      ].join('\n'),
      navigationKeyboard([
        [
          {
            text: '✅ Да, запустить без оплаты',
            callback_data: `order:free:confirm:${orderId}`,
          },
        ],
        [{ text: '↩️ Назад к оплате', callback_data: `order:pay:${orderId}` }],
      ]),
    );
  }

  private async completeAdminFreeOrder(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.paymentReview === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    let order: { publicId: string; status: OrderStatus };
    try {
      order = await this.paymentReview.waiveOwnOrderPayment(user, orderId);
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof ForbiddenException ||
        error instanceof NotFoundException
      ) {
        return this.showOrderCard(update, user, orderId);
      }
      throw error;
    }
    await this.clearSession(user.id);
    this.logger.info(
      { orderId, errorCode: 'ADMIN_ORDER_PAYMENT_WAIVED' },
      'Administrator order sent to production without payment',
    );
    return this.screen(
      update,
      [
        '<b>✅ Заказ запущен без оплаты</b>',
        '',
        `Заказ: <code>${escapeHtml(order.publicId)}</code>`,
        `Статус: ${this.orderStatus(order.status)}`,
        '',
        'Производственное задание и компиляция создаются автоматически в течение минуты. Заказ виден в «📦 Мои заказы» и в админке «Заказы».',
      ].join('\n'),
      navigationKeyboard([
        [{ text: '📦 Открыть заказ', callback_data: `order:v:${orderId}` }],
        [{ text: '📦 Мои заказы', callback_data: BOT_CALLBACKS.MY_ORDERS }],
      ]),
    );
  }

  /** First page of the order written with its handwriting, as a picture. */
  private async showOrderPreview(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    const owned = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      select: { id: true },
    });
    if (owned === null || this.orderPreview === undefined) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const preview = await this.orderPreview.renderFirstPage(orderId);
    if (preview === null) {
      return this.acknowledge(
        update,
        'Не удалось построить пример страницы. Напиши в поддержку — мы проверим документ.',
      );
    }
    return {
      chatId: update.chatId,
      callbackAnswer: 'Пример страницы отправлен',
      photo: {
        body: preview.png,
        filename: 'preview-page-1.png',
        caption: this.previewCaption(preview),
      },
    };
  }

  /** Public for the analysis notification of the transport. */
  async orderPreviewPhoto(
    orderId: string,
  ): Promise<{ body: Buffer; filename: string; caption: string } | null> {
    const preview = await this.orderPreview?.renderFirstPage(orderId);
    if (preview === undefined || preview === null) return null;
    return {
      body: preview.png,
      filename: 'preview-page-1.png',
      caption: this.previewCaption(preview),
    };
  }

  private previewCaption(preview: {
    handwritingName: string;
    defaultHandwriting: boolean;
    pageFormat: string;
    pageCount: number;
    notes: string[];
  }): string {
    return [
      '👁 Так будет выглядеть первая страница твоей работы.',
      `Почерк: ${preview.handwritingName}${preview.defaultHandwriting ? ' (пример: твой почерк ещё не готов или не выбран)' : ''}.`,
      `Формат: ${preview.pageFormat}.`,
      `Всего страниц после переноса: ${preview.pageCount}.`,
      ...preview.notes,
      'Плоттер пишет настоящей синей ручкой; живой почерк немного отличается от строки к строке.',
    ].join('\n');
  }

  private async choosePaymentMethod(
    update: ParsedBotUpdate,
    user: User,
    method: PaymentMethod,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_PAYMENT_METHOD ||
      session.orderId === null ||
      this.invoices === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const blocked = await this.blockPaymentWithoutAnalysis(
      update,
      user,
      session.orderId,
    );
    if (blocked !== null) return blocked;
    const pendingInvoice = await this.prisma.invoice.findFirst({
      where: {
        orderId: session.orderId,
        order: { userId: user.id },
        status: { in: ['DRAFT', 'ISSUED'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (pendingInvoice === null) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    // An issued invoice keeps its snapshot: it stays payable even if the
    // method was disabled afterwards. Only new issuances check availability.
    const alreadyIssued =
      pendingInvoice.status === 'ISSUED' &&
      pendingInvoice.paymentMethod === method;
    if (
      !alreadyIssued &&
      !(await this.availablePaymentMethods()).includes(method)
    ) {
      return {
        ...(await this.paymentMethodResponse(
          update,
          pendingInvoice,
          BOT_MESSAGES.PAYMENT_METHOD_UNAVAILABLE,
        )),
        callbackAnswer: BOT_MESSAGES.PAYMENT_METHOD_UNAVAILABLE,
      };
    }
    if (!this.hasAcceptedPaymentTerms(user)) {
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_PAYMENT_METHOD,
        session.orderId,
        undefined,
        {
          ...this.orderFlowData(session.flowData),
          pendingPaymentMethod: method,
        },
      );
      return this.paymentTermsConsentScreen(update);
    }
    let invoice: Awaited<ReturnType<InvoicesService['issueInvoice']>>;
    try {
      invoice = await this.issueInvoiceWithRecovery(
        user,
        session.orderId,
        pendingInvoice.publicId,
        method,
      );
    } catch (error) {
      // Disabled between the screen and the click: redraw, never silence.
      if (error instanceof ServiceUnavailableException) {
        return {
          ...(await this.paymentMethodResponse(
            update,
            pendingInvoice,
            BOT_MESSAGES.PAYMENT_METHOD_UNAVAILABLE,
          )),
          callbackAnswer: BOT_MESSAGES.PAYMENT_METHOD_UNAVAILABLE,
        };
      }
      // Every known issuance conflict gets its own screen and a way out;
      // a client payment flow never ends on a generic "state changed".
      if (error instanceof ConflictException) {
        return this.invoiceIssueConflictResponse(
          update,
          user,
          session.orderId,
          method,
          error,
        );
      }
      throw error;
    }
    return this.showIssuedInvoice(update, user, session.orderId, invoice);
  }

  /** Shows the details of an issued invoice and waits for the evidence. */
  private async showIssuedInvoice(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    invoice: Parameters<BotService['paymentDetailsScreen']>[2],
    options: { notice?: string; allowMethodChange?: boolean } = {},
  ): Promise<BotResponse> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId: user.id },
      select: { publicId: true },
    });
    if (order === null) throw new ForbiddenException();
    const session = await this.getSession(user.id);
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_PAYMENT_EVIDENCE,
      orderId,
      undefined,
      {
        ...this.orderFlowData(
          session?.orderId === orderId ? session.flowData : null,
        ),
        paymentStep: 'details',
      },
    );
    return this.paymentDetailsScreen(update, user, invoice, order.publicId, {
      orderId,
      notice: options.notice,
      extraRows:
        options.allowMethodChange === true
          ? [
              [
                {
                  text: '🔁 Сменить способ оплаты',
                  callback_data: `event:reinvoice:${orderId}`,
                },
              ],
            ]
          : [],
    });
  }

  /**
   * Issues the invoice and recovers from the two conflicts that a repeat can
   * fix: an expired capacity hold (re-reserved with the same service as the
   * quote confirmation) and a lost version race (one retry).
   */
  private async issueInvoiceWithRecovery(
    user: User,
    orderId: string,
    invoicePublicId: string,
    method: PaymentMethod,
  ): Promise<Awaited<ReturnType<InvoicesService['issueInvoice']>>> {
    const invoices = this.invoices!;
    try {
      return await invoices.issueInvoice(user, invoicePublicId, method);
    } catch (error) {
      const code = invoiceIssueConflictCode(error);
      if (code === INVOICE_ISSUE_CONFLICT.RESERVATION_EXPIRED) {
        if (!(await this.renewPaymentReservation(user, orderId))) throw error;
        return invoices.issueInvoice(user, invoicePublicId, method);
      }
      if (code === INVOICE_ISSUE_CONFLICT.VERSION_CONFLICT) {
        return invoices.issueInvoice(user, invoicePublicId, method);
      }
      throw error;
    }
  }

  /** `true` when the order holds an unexpired capacity reservation again. */
  private async renewPaymentReservation(
    user: User,
    orderId: string,
  ): Promise<boolean> {
    if (this.capacity === undefined) return false;
    try {
      const result = await this.capacity.reserve(user, orderId);
      return result.reservation !== null;
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof NotFoundException
      ) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Payment method screen that never offers payment buttons for an invoice
   * whose capacity hold has already expired: the hold is renewed first, and
   * if that is impossible the client gets the "hold expired" step instead.
   */
  private async paymentMethodScreen(
    update: ParsedBotUpdate,
    user: User,
    invoice: {
      amountKgs: Prisma.Decimal;
      publicId: string;
      orderId?: string;
      kind?: string;
      status?: string;
    },
    notice?: string,
  ): Promise<BotResponse> {
    if (
      this.capacity !== undefined &&
      invoice.orderId !== undefined &&
      invoice.kind === 'INITIAL' &&
      invoice.status === 'DRAFT'
    ) {
      const held = await this.prisma.capacityReservation.findFirst({
        where: {
          orderId: invoice.orderId,
          status: 'HELD',
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (
        held === null &&
        !(await this.renewPaymentReservation(user, invoice.orderId))
      ) {
        return this.reservationExpiredScreen(update, invoice.orderId);
      }
    }
    return this.paymentMethodResponse(update, invoice, notice, user);
  }

  private reservationExpiredScreen(
    update: ParsedBotUpdate,
    orderId: string,
    method?: PaymentMethod,
  ): BotResponse {
    const retry =
      method === PaymentMethod.BANK_CARD
        ? BOT_CALLBACKS.ORDER_PAYMENT_BANK
        : method === PaymentMethod.USDT_TRC20
          ? BOT_CALLBACKS.ORDER_PAYMENT_USDT
          : `order:pay:${orderId}`;
    return this.screen(
      update,
      [
        '<b>⏳ Бронь срока истекла</b>',
        '',
        'Резерв времени в очереди для этого заказа истёк, а прежний срок сейчас занять не удалось. Пересчитаем срок и сумму: нажмите «🔄 Пересчитать срок» — бот заново проверит очередь. Заказ и параметры сохранены, деньги не списывались.',
        '',
        'Если срок по-прежнему недоступен, администратор проверит загрузку и предложит подтверждённый вариант — напишите в поддержку.',
      ].join('\n'),
      navigationKeyboard([
        [{ text: '🔄 Пересчитать срок', callback_data: retry }],
        [{ text: '📦 Открыть заказ', callback_data: `order:v:${orderId}` }],
        [{ text: '📞 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }],
      ]),
    );
  }

  private async invoiceIssueConflictResponse(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
    method: PaymentMethod,
    error: ConflictException,
  ): Promise<BotResponse> {
    const code: InvoiceIssueConflictCode | 'UNKNOWN' =
      invoiceIssueConflictCode(error) ?? 'UNKNOWN';
    this.logger.warn(
      {
        updateId: update.updateId.toString(),
        requestId: this.requestId(update.updateId),
        errorCode: `PAYMENT_ISSUE_${code}`,
        errorMessage: error.message,
        paymentMethod: method,
      },
      'Invoice issuance conflict',
    );
    if (code === INVOICE_ISSUE_CONFLICT.RESERVATION_EXPIRED) {
      return this.reservationExpiredScreen(update, orderId, method);
    }
    if (code === INVOICE_ISSUE_CONFLICT.DOCUMENT_NOT_ANALYZED) {
      return (
        (await this.blockPaymentWithoutAnalysis(update, user, orderId)) ??
        this.orderCardAfterPaymentConflict(update, user, orderId)
      );
    }
    if (
      code === INVOICE_ISSUE_CONFLICT.NOT_DRAFT ||
      code === INVOICE_ISSUE_CONFLICT.VERSION_CONFLICT
    ) {
      const issued = await this.findIssuedInvoice(user.id, orderId);
      if (issued !== null) {
        const underReview = await this.prisma.paymentAttempt.count({
          where: { invoiceId: issued.id, status: 'UNDER_REVIEW' },
        });
        const issuedMethod = issued.paymentMethod;
        return this.showIssuedInvoice(update, user, orderId, issued, {
          notice:
            issuedMethod !== null && issuedMethod !== method
              ? `ℹ️ По этому заказу уже выставлен счёт: ${paymentViews.METHOD_SHORT_LABELS[issuedMethod]}. Оплатите его по реквизитам ниже${underReview === 0 ? ' или смените способ оплаты' : ''}.`
              : undefined,
          allowMethodChange: underReview === 0,
        });
      }
      return this.orderCardAfterPaymentConflict(update, user, orderId);
    }
    if (
      code === INVOICE_ISSUE_CONFLICT.ORDER_NOT_PAYABLE ||
      code === INVOICE_ISSUE_CONFLICT.OBLIGATION_ACTIVE
    ) {
      return this.orderCardAfterPaymentConflict(update, user, orderId);
    }
    return this.paymentIssueFailedScreen(update, user, orderId);
  }

  private async orderCardAfterPaymentConflict(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    const card = await this.showOrderCard(update, user, orderId);
    const notice =
      'ℹ️ Этот счёт уже нельзя оплатить: заказ или счёт изменился. Ниже — актуальное состояние заказа и следующий шаг.';
    return card.text === undefined
      ? card
      : { ...card, text: `${notice}\n\n${card.text}` };
  }

  private paymentIssueFailedScreen(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): BotResponse {
    const adminReference =
      user.role === UserRole.ADMIN
        ? `\n\nКод обращения: <code>${this.requestId(update.updateId)}</code>`
        : '';
    return this.screen(
      update,
      `<b>⚠️ Не удалось выдать реквизиты</b>\n\nСчёт не выставлен, деньги не списывались. Откройте заказ — бот покажет актуальный шаг, или напишите в поддержку.${adminReference}`,
      navigationKeyboard([
        [{ text: '📦 Открыть заказ', callback_data: `order:v:${orderId}` }],
        [{ text: '📞 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }],
      ]),
    );
  }

  private paymentDetailsScreen(
    update: ParsedBotUpdate,
    user: User,
    invoice: {
      amountKgs: Prisma.Decimal;
      amountUsdt: Prisma.Decimal | null;
      exchangeRate: Prisma.Decimal | null;
      publicId: string;
      expiresAt: Date | null;
      paymentDetailsSnapshot: unknown;
    },
    orderPublicId: string,
    options: {
      notice?: string;
      extraRows?: BotInlineKeyboard['inline_keyboard'];
      orderId?: string;
    } = {},
  ): BotResponse {
    const details = readPaymentDetailsSnapshot(invoice.paymentDetailsSnapshot);
    options = {
      ...options,
      extraRows: [
        ...(options.extraRows ?? []),
        ...this.adminFreeRows(user, options.orderId),
      ],
    };
    const noticeLines =
      options.notice === undefined ? [] : [options.notice, ''];
    const deadline =
      invoice.expiresAt === null
        ? 'истечения счёта'
        : formatBishkekDate(invoice.expiresAt);
    const rows: BotInlineKeyboard['inline_keyboard'] = [];
    if (this.hasAcceptedPaymentTerms(user)) {
      rows.push([
        {
          text: '✅ Я оплатил',
          callback_data: BOT_CALLBACKS.ORDER_PAYMENT_DONE,
        },
      ]);
    }
    if (details.method !== PaymentMethod.USDT_TRC20) {
      const cardNumber = details.cardNumber ?? '';
      if (cardNumber !== '') {
        rows.push([copyButton('📋 Скопировать номер карты', cardNumber)]);
      }
      rows.push(...(options.extraRows ?? []));
      return this.screen(
        update,
        [
          '<b>💳 Оплата по карте</b>',
          '',
          ...noticeLines,
          `Сумма: <b>${formatKgs(invoice.amountKgs)}</b>`,
          ...paymentViews.clientDetailsBlock({
            method: PaymentMethod.BANK_CARD,
            cardNumber,
            recipient: details.recipient,
            bankName: details.bankName,
            clientNote: details.clientNote,
          }),
          `Заказ: <code>${escapeHtml(orderPublicId)}</code>`,
          `Счёт: <code>${escapeHtml(invoice.publicId)}</code>`,
          '',
          `В комментарии к переводу укажи сумму, номер заказа и Telegram username: ${user.username === null ? 'username не указан — используй номер заказа' : `@${escapeHtml(user.username)}`}.`,
          '',
          paymentViews.exactAmountWarning(invoice.amountKgs),
          '',
          `Оплати до ${deadline}, затем нажми «✅ Я оплатил» и отправь PDF-чек. Отправка чека не означает подтверждение оплаты — его проверит администратор.`,
        ].join('\n'),
        navigationKeyboard(rows, BOT_CALLBACKS.MY_ORDERS),
      );
    }
    const wallet = details.walletAddress ?? '';
    if (wallet !== '')
      rows.push([copyButton('📋 Скопировать кошелёк', wallet)]);
    if (invoice.amountUsdt !== null) {
      rows.push([
        copyButton('📋 Скопировать сумму', invoice.amountUsdt.toFixed(6)),
      ]);
    }
    rows.push(...(options.extraRows ?? []));
    return this.screen(
      update,
      [
        '<b>₮ Оплата USDT</b>',
        '',
        ...noticeLines,
        `Сумма: <b>${invoice.amountUsdt?.toFixed(6) ?? '—'} USDT</b> — переведите ровно эту сумму`,
        `Эквивалент: ${formatKgs(invoice.amountKgs)}`,
        `Курс: 1 USDT = ${invoice.exchangeRate === null ? '—' : paymentViews.formatRate(invoice.exchangeRate)} KGS`,
        ...paymentViews.clientDetailsBlock({
          method: PaymentMethod.USDT_TRC20,
          walletAddress: wallet,
          clientNote: details.clientNote,
        }),
        `Заказ: <code>${escapeHtml(orderPublicId)}</code>`,
        '',
        paymentViews.exactAmountWarning(invoice.amountKgs, invoice.amountUsdt),
        '',
        `Оплати до ${deadline}, затем нажми «✅ Я оплатил»: бот попросит хеш транзакции (TXID) и скриншот перевода.`,
      ].join('\n'),
      navigationKeyboard(rows, BOT_CALLBACKS.MY_ORDERS),
    );
  }

  private paymentTermsConsentScreen(update: ParsedBotUpdate): BotResponse {
    return this.screen(
      update,
      `${BOT_MESSAGES.PAYMENT_TERMS}\n\n${BOT_MESSAGES.PAYMENT_TERMS_CONSENT}`,
      navigationKeyboard([
        [
          {
            text: '✅ Понятно, согласен',
            callback_data: BOT_CALLBACKS.ORDER_PAYMENT_TERMS_ACCEPT,
          },
        ],
        [{ text: '📞 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }],
      ]),
    );
  }

  private showPaymentRules(update: ParsedBotUpdate): BotResponse {
    return this.screen(
      update,
      BOT_MESSAGES.PAYMENT_TERMS,
      navigationKeyboard([], BOT_CALLBACKS.HELP),
    );
  }

  private async acceptPaymentTerms(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const acceptedAt = new Date();
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        paymentTermsVersion: PAYMENT_TERMS_VERSION,
        paymentTermsAcceptedAt: acceptedAt,
      },
    });
    const accepted: User = {
      ...user,
      paymentTermsVersion: PAYMENT_TERMS_VERSION,
      paymentTermsAcceptedAt: acceptedAt,
    };
    const session = await this.getSession(user.id);
    const pending = this.record(session?.flowData)?.pendingPaymentMethod;
    if (
      session?.state === BotSessionState.AWAITING_PAYMENT_METHOD &&
      (pending === PaymentMethod.BANK_CARD ||
        pending === PaymentMethod.USDT_TRC20)
    ) {
      return this.choosePaymentMethod(update, accepted, pending);
    }
    if (
      session?.state === BotSessionState.AWAITING_PAYMENT_EVIDENCE &&
      session.orderId !== null
    ) {
      return this.resumePayment(update, accepted, session.orderId);
    }
    return this.screen(
      update,
      '<b>✅ Правила оплаты приняты</b>\n\nВернитесь к заказу, чтобы продолжить оплату.',
      navigationKeyboard([], BOT_CALLBACKS.MY_ORDERS),
    );
  }

  private findIssuedInvoice(userId: string, orderId: string) {
    return this.prisma.invoice.findFirst({
      where: { orderId, order: { userId }, status: 'ISSUED' },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** «✅ Я оплатил»: asks for the evidence of the invoice method. */
  private async startPaymentEvidence(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_PAYMENT_EVIDENCE ||
      session.orderId === null
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    if (!this.hasAcceptedPaymentTerms(user)) {
      return this.paymentTermsConsentScreen(update);
    }
    const invoice = await this.findIssuedInvoice(user.id, session.orderId);
    if (invoice === null) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const usdt = invoice.paymentMethod === PaymentMethod.USDT_TRC20;
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_PAYMENT_EVIDENCE,
      session.orderId,
      undefined,
      {
        ...this.orderFlowData(session.flowData),
        paymentStep: usdt ? 'txid' : 'receipt',
      },
    );
    const back = navigationKeyboard([
      [
        {
          text: '⬅️ К реквизитам',
          callback_data: `order:pay:${session.orderId}`,
        },
      ],
    ]);
    return usdt
      ? this.screen(
          update,
          '<b>🔗 Шаг 1 из 2 — хеш транзакции</b>\n\nОтправь хеш транзакции (TXID) одним сообщением: 64 символа 0–9 и a–f. Его можно скопировать в кошельке или на tronscan.org.\n\nПосле хеша бот попросит скриншот перевода — без обоих подтверждений платёж не принимается на проверку.',
          back,
        )
      : this.screen(
          update,
          '<b>📄 Отправь PDF-чек</b>\n\nОтправь чек перевода документом в формате PDF. Чек проверит администратор и сверит сумму со счётом.',
          back,
        );
  }

  private async handlePaymentEvidenceText(
    update: ParsedBotUpdate,
    user: User,
    session: NonNullable<Awaited<ReturnType<BotService['getSession']>>>,
  ): Promise<BotResponse> {
    if (update.action.kind !== 'text' || session.orderId === null) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    const invoice = await this.findIssuedInvoice(user.id, session.orderId);
    if (
      invoice === null ||
      this.payments === undefined ||
      invoice.paymentMethod !== PaymentMethod.USDT_TRC20
    ) {
      return this.reply(update, 'Отправь PDF-чек документом.');
    }
    if (!this.hasAcceptedPaymentTerms(user)) {
      return this.paymentTermsConsentScreen(update);
    }
    const flow = this.record(session.flowData);
    if (flow?.paymentStep === 'screenshot') {
      return this.reply(
        update,
        'Хеш уже получен. Теперь отправь скриншот перевода: фото или файл JPG, PNG, WebP.',
      );
    }
    let transactionHash: string;
    try {
      transactionHash = await this.payments.assertTransactionHashAvailable(
        update.action.text,
      );
    } catch (error) {
      if (
        error instanceof BadRequestException &&
        error.message === TRANSACTION_HASH_INVALID
      ) {
        return this.reply(update, BOT_MESSAGES.PAYMENT_TXID_INVALID);
      }
      if (
        error instanceof ConflictException &&
        error.message === TRANSACTION_ALREADY_SUBMITTED
      ) {
        return this.reply(update, BOT_MESSAGES.PAYMENT_TRANSACTION_DUPLICATE);
      }
      throw error;
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_PAYMENT_EVIDENCE,
      session.orderId,
      undefined,
      {
        ...this.orderFlowData(session.flowData),
        paymentStep: 'screenshot',
        transactionHash,
      },
    );
    return this.screen(
      update,
      `<b>🖼 Шаг 2 из 2 — скриншот перевода</b>\n\nХеш принят: <code>${escapeHtml(transactionHash)}</code>\n\nТеперь отправь скриншот перевода из кошелька: фото или файл JPG, PNG, WebP.`,
      navigationKeyboard([
        [
          {
            text: '⬅️ К реквизитам',
            callback_data: `order:pay:${session.orderId}`,
          },
        ],
      ]),
    );
  }

  /** PDF receipt (card) or transfer screenshot (USDT, after the TXID). */
  private async handlePaymentEvidenceFile(
    update: ParsedBotUpdate,
    user: User,
    session: NonNullable<Awaited<ReturnType<BotService['getSession']>>>,
  ): Promise<BotResponse> {
    if (session.orderId === null) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    const invoice = await this.findIssuedInvoice(user.id, session.orderId);
    if (
      invoice === null ||
      this.payments === undefined ||
      this.telegramFiles === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    if (!this.hasAcceptedPaymentTerms(user)) {
      return this.paymentTermsConsentScreen(update);
    }
    if (invoice.paymentMethod !== PaymentMethod.USDT_TRC20) {
      if (update.action.kind !== 'document') {
        return this.receiptRejectedScreen(update, session.orderId, null);
      }
      // The content is checked by signature; Telegram may omit the
      // extension or declare `application/x-pdf` / an empty type.
      const stream = await this.telegramFiles.download(update.action.fileId);
      try {
        await this.payments.submitBankReceipt(user, invoice.publicId, {
          originalName: update.action.fileName,
          declaredMimeType: update.action.mimeType,
          declaredSize: update.action.fileSize,
          stream,
        });
      } catch (error) {
        if (error instanceof BadRequestException) {
          this.logger.warn(
            {
              orderId: session.orderId,
              errorCode: isReceiptErrorCode(error.message)
                ? error.message
                : 'RECEIPT_REJECTED',
            },
            'Bank receipt rejected',
          );
          return this.receiptRejectedScreen(
            update,
            session.orderId,
            error.message,
          );
        }
        throw error;
      }
      await this.clearSession(user.id);
      return this.screen(
        update,
        '<b>✅ Чек получен</b>\n\nОплата ожидает ручной проверки администратора. Мы сообщим результат отдельно. Повторно отправлять чек не нужно.',
        navigationKeyboard([], BOT_CALLBACKS.MY_ORDERS),
      );
    }
    const flow = this.record(session.flowData);
    if (
      flow?.paymentStep !== 'screenshot' ||
      typeof flow.transactionHash !== 'string'
    ) {
      return this.reply(
        update,
        'Сначала отправь хеш транзакции (TXID) текстом, затем скриншот перевода.',
      );
    }
    let file: {
      fileId: string;
      originalName: string;
      mimeType: string;
      size: number;
    };
    if (update.action.kind === 'photo') {
      file = {
        fileId: update.action.fileId,
        originalName: 'screenshot.jpg',
        mimeType: 'image/jpeg',
        size: update.action.fileSize,
      };
    } else if (
      update.action.kind === 'document' &&
      /^image\/(jpeg|png|webp)$/u.test(update.action.mimeType)
    ) {
      file = {
        fileId: update.action.fileId,
        originalName: update.action.fileName,
        mimeType: update.action.mimeType,
        size: update.action.fileSize,
      };
    } else {
      return this.reply(
        update,
        'Скриншот принимается как фото или файл JPG, PNG, WebP.',
      );
    }
    const stream = await this.telegramFiles.download(file.fileId);
    try {
      await this.payments.submitUsdtPayment(
        user,
        invoice.publicId,
        flow.transactionHash,
        {
          originalName: file.originalName,
          declaredMimeType: file.mimeType,
          declaredSize: file.size,
          stream,
        },
      );
    } catch (error) {
      if (
        error instanceof ConflictException &&
        error.message === TRANSACTION_ALREADY_SUBMITTED
      ) {
        await this.setSession(
          user.id,
          BotSessionState.AWAITING_PAYMENT_EVIDENCE,
          session.orderId,
          undefined,
          { ...this.orderFlowData(session.flowData), paymentStep: 'txid' },
        );
        return this.reply(update, BOT_MESSAGES.PAYMENT_TRANSACTION_DUPLICATE);
      }
      if (error instanceof BadRequestException) {
        return this.reply(
          update,
          'Файл не похож на изображение JPG, PNG или WebP допустимого размера. Отправь скриншот ещё раз.',
        );
      }
      throw error;
    }
    await this.clearSession(user.id);
    return this.screen(
      update,
      '<b>✅ Оплата отправлена на проверку</b>\n\nХеш транзакции и скриншот получены. Администратор сверит перевод вручную, мы сообщим результат отдельно.',
      navigationKeyboard([], BOT_CALLBACKS.MY_ORDERS),
    );
  }

  /**
   * Invariant «no payment without a COMPLETED analysis of the current file»:
   * when it is broken the unpaid invoice is cancelled, the order returns to
   * CONFIGURING and the client sees the document step instead of payment.
   */
  private async blockPaymentWithoutAnalysis(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse | null> {
    if (this.invoices === undefined) return null;
    if (await this.invoices.ensurePayableDocument(user, orderId)) return null;
    this.logger.warn(
      { orderId, errorCode: 'PAYMENT_BLOCKED_DOCUMENT_NOT_ANALYZED' },
      'Payment blocked: the current document has no completed analysis',
    );
    const response = await this.resolveOrderStep(update, user, orderId);
    const notice =
      'ℹ️ Оплата недоступна: документ в заказе не прошёл анализ. Счёт отменён — замените DOCX, и мы пересчитаем стоимость.';
    return response.text === undefined
      ? response
      : { ...response, text: `${notice}\n\n${response.text}` };
  }

  /** «Анализ не удался: <причина>» with what to do and how to recover. */
  private analysisFailedScreen(
    update: ParsedBotUpdate,
    orderId: string,
    summary: Pick<
      OrderSummaryView,
      'fileName' | 'analysisFailureCode' | 'analysisPaperSizes'
    >,
  ): BotResponse {
    const failure = describeAnalysisFailure(
      summary.analysisFailureCode,
      summary.analysisPaperSizes,
    );
    const rows: BotInlineKeyboard['inline_keyboard'] = [];
    if (failure.retryable) {
      rows.push([
        {
          text: '🔄 Повторить анализ',
          callback_data: `order:reanalyze:${orderId}`,
        },
      ]);
    }
    rows.push([
      {
        text: '📎 Заменить DOCX',
        callback_data: BOT_CALLBACKS.ORDER_REPLACE_DOCUMENT,
      },
    ]);
    rows.push([
      {
        text: '📝 Как оформить Word',
        callback_data: BOT_CALLBACKS.WORD_GUIDE,
      },
    ]);
    return this.screen(
      update,
      [
        '<b>⚠️ Анализ не удался</b>',
        '',
        `Файл: ${escapeHtml(summary.fileName ?? 'DOCX')}`,
        '',
        escapeHtml(failure.reason),
        escapeHtml(failure.action),
        '',
        'Новый файл можно отправить прямо в этот чат.',
      ].join('\n'),
      navigationKeyboard(rows),
    );
  }

  /** «🔄 Повторить анализ»: analyzes the current file again. */
  private async retryDocumentAnalysis(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    if (this.documents === undefined) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    try {
      await this.documents.retryAnalysis(user, orderId);
    } catch (error) {
      if (error instanceof ConflictException) {
        return this.resolveOrderStep(update, user, orderId);
      }
      throw error;
    }
    return this.resolveOrderStep(update, user, orderId);
  }

  /** «📎 Заменить DOCX» from a card or notification: binds the order first. */
  private async replaceDocumentForOrder(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    if (this.orders === undefined) {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    const summary = await this.orders.getSummary(user, orderId);
    if (summary.status !== 'CREATED' && summary.status !== 'CONFIGURING') {
      return this.showOrderCard(update, user, orderId);
    }
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_DOCUMENT,
      orderId,
      undefined,
      {},
    );
    return this.replaceDocument(update, user);
  }

  /**
   * The card receipt was not accepted: names the reason and keeps the client
   * in AWAITING_PAYMENT_EVIDENCE so another file can be sent right away.
   */
  private receiptRejectedScreen(
    update: ParsedBotUpdate,
    orderId: string,
    code: string | null,
  ): BotResponse {
    const reason = isReceiptErrorCode(code)
      ? RECEIPT_REJECTION_REASONS[code]
      : code === null
        ? 'Чек принимается файлом PDF (документом, не фото).'
        : 'Не удалось принять файл. Сохраните чек заново из приложения банка и отправьте PDF ещё раз.';
    return this.screen(
      update,
      `<b>⚠️ Чек не принят</b>\n\n${escapeHtml(reason)}\n\nПросто отправьте другой PDF-файл в этот чат — заказ открывать заново не нужно.`,
      navigationKeyboard([
        [
          {
            text: '📎 Отправить другой файл',
            callback_data: BOT_CALLBACKS.ORDER_PAYMENT_DONE,
          },
        ],
        [{ text: '⬅️ К реквизитам', callback_data: `order:pay:${orderId}` }],
        [{ text: '💬 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }],
      ]),
    );
  }

  /** «💳 Новый счёт» after a rejection: replaces the issued invoice. */
  private async reissueAfterRejection(
    update: ParsedBotUpdate,
    user: User,
    orderId: string,
  ): Promise<BotResponse> {
    const issued = await this.findIssuedInvoice(user.id, orderId);
    if (issued !== null && this.invoices !== undefined) {
      try {
        await this.invoices.createReplacementDraft(user, issued.publicId);
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
    const response = await this.resumePayment(update, user, orderId);
    return { ...response, presentation: 'new-screen' };
  }

  // ─── Admin: payment method settings ─────────────────────────────────────

  private async setPaymentConfigSession(
    userId: string,
    state: BotSessionState,
    flowData: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.botSession.upsert({
      where: { userId },
      create: {
        userId,
        state,
        flowData: flowData as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
      update: {
        state,
        orderId: null,
        returnState: null,
        flowData: flowData as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        version: { increment: 1 },
      },
    });
  }

  /** Drops unconfirmed values from the session (confirm / cancel / expiry). */
  private async clearPaymentConfigFlow(userId: string): Promise<void> {
    const session = await this.getSession(userId);
    if (session !== null && PAYMENT_CONFIG_STATES.has(session.state)) {
      await this.clearFlow(userId);
    }
  }

  private paymentInputDeadline(): string {
    return new Date(Date.now() + PAYMENT_CONFIG_INPUT_TTL_MS).toISOString();
  }

  private paymentFlowExpired(flow: Record<string, unknown> | null): boolean {
    if (typeof flow?.expiresAt !== 'string') return true;
    const deadline = Date.parse(flow.expiresAt);
    return !Number.isFinite(deadline) || deadline <= Date.now();
  }

  private async handlePaymentConfigCallback(
    update: ParsedBotUpdate,
    user: User,
    callback: string,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.paymentConfigs === undefined ||
      this.exchangeRates === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    if (update.chatType !== undefined && update.chatType !== 'private') {
      return this.acknowledge(update, BOT_MESSAGES.PRIVATE_CHAT_ONLY);
    }
    const input = PAYMENT_INPUT_CALLBACKS[callback];
    if (input !== undefined) {
      return this.startPaymentConfigInput(
        update,
        user,
        input.field,
        input.method,
      );
    }
    switch (callback) {
      case BOT_CALLBACKS.ADMIN_PAYCFG:
        await this.clearPaymentConfigFlow(user.id);
        return this.showPaymentConfigOverview(update);
      case BOT_CALLBACKS.ADMIN_PAYCFG_CARD:
        await this.clearPaymentConfigFlow(user.id);
        return this.showPaymentMethodConfig(update, PaymentMethod.BANK_CARD);
      case BOT_CALLBACKS.ADMIN_PAYCFG_USDT:
        await this.clearPaymentConfigFlow(user.id);
        return this.showPaymentMethodConfig(update, PaymentMethod.USDT_TRC20);
      case BOT_CALLBACKS.ADMIN_PAYCFG_CARD_TOGGLE:
        return this.togglePaymentMethod(update, user, PaymentMethod.BANK_CARD);
      case BOT_CALLBACKS.ADMIN_PAYCFG_USDT_TOGGLE:
        return this.togglePaymentMethod(update, user, PaymentMethod.USDT_TRC20);
      case BOT_CALLBACKS.ADMIN_PAYCFG_CONFIRM:
        return this.confirmPaymentConfigChange(update, user);
      case BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL:
        return this.cancelPaymentConfigChange(update, user);
      case BOT_CALLBACKS.ADMIN_PAYCFG_RETRY:
        return this.retryPaymentConfigInput(update, user);
      case BOT_CALLBACKS.ADMIN_PAYCFG_CLEAR:
        return this.clearOptionalPaymentField(update, user);
      case BOT_CALLBACKS.ADMIN_PAYCFG_HISTORY:
        await this.clearPaymentConfigFlow(user.id);
        return this.showPaymentConfigHistory(update);
      case BOT_CALLBACKS.ADMIN_PAYCFG_RATE:
        return this.startRateInput(update, user);
      case BOT_CALLBACKS.ADMIN_PAYCFG_RATE_SKIP_NOTE:
        return this.skipRateNote(update, user);
      case BOT_CALLBACKS.ADMIN_PAYCFG_RATE_KEEP:
        return this.startRateKeep(update, user);
      case BOT_CALLBACKS.ADMIN_PAYCFG_RATE_REVOKE:
        return this.startRateRevoke(update, user);
      case BOT_CALLBACKS.ADMIN_PAYCFG_RATE_HISTORY:
        await this.clearPaymentConfigFlow(user.id);
        return this.showRateHistory(update);
      default:
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
  }

  private async showPaymentConfigOverview(
    update: ParsedBotUpdate,
    notice?: string,
  ): Promise<BotResponse> {
    const configs = this.paymentConfigs!;
    const now = new Date();
    const [card, usdt, rate, latestRate, available] = await Promise.all([
      configs.getActive(PaymentMethod.BANK_CARD),
      configs.getActive(PaymentMethod.USDT_TRC20),
      this.exchangeRates!.getEffective(now),
      this.exchangeRates!.getLatest(),
      configs.getAvailableMethods(now),
    ]);
    const text = paymentViews.overviewText({
      card,
      usdt,
      rate,
      latestRate,
      available,
      bankFlowAllowed: configs.isBankFlowTechnicallyAllowed(),
      missingReceiptVariables: configs.missingReceiptUploadVariables(),
      now,
    });
    return this.screen(
      update,
      notice === undefined ? text : `${notice}\n\n${text}`,
      navigationKeyboard(
        [
          [
            {
              text: '💳 Карта',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CARD,
            },
            {
              text: '₮ USDT TRC20',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_USDT,
            },
          ],
          [
            {
              text: '🕘 История',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_HISTORY,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_OPEN,
      ),
    );
  }

  private async showPaymentMethodConfig(
    update: ParsedBotUpdate,
    method: PaymentMethod,
    notice?: string,
  ): Promise<BotResponse> {
    const configs = this.paymentConfigs!;
    const now = new Date();
    const [config, available] = await Promise.all([
      configs.getActive(method),
      configs.getAvailableMethods(now),
    ]);
    const visible = available.includes(method);
    const toggle = {
      text: config?.enabled === true ? '⏸ Выключить' : '▶️ Включить',
      callback_data:
        method === PaymentMethod.BANK_CARD
          ? BOT_CALLBACKS.ADMIN_PAYCFG_CARD_TOGGLE
          : BOT_CALLBACKS.ADMIN_PAYCFG_USDT_TOGGLE,
    };
    if (method === PaymentMethod.BANK_CARD) {
      return this.screen(
        update,
        paymentViews.cardScreenText(config, visible, notice, {
          bankFlowAllowed: configs.isBankFlowTechnicallyAllowed(),
          missingReceiptVariables: configs.missingReceiptUploadVariables(),
        }),
        navigationKeyboard(
          [
            [
              {
                text: '✏️ Номер карты',
                callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CARD_NUMBER,
              },
            ],
            [
              {
                text: '👤 Получатель',
                callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CARD_RECIPIENT,
              },
              {
                text: '🏦 Банк',
                callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CARD_BANK,
              },
            ],
            [
              {
                text: '💬 Подсказка клиенту',
                callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_NOTE_CARD,
              },
            ],
            [toggle],
          ],
          BOT_CALLBACKS.ADMIN_PAYCFG,
        ),
      );
    }
    const [rate, latestRate] = await Promise.all([
      this.exchangeRates!.getEffective(now),
      this.exchangeRates!.getLatest(),
    ]);
    return this.screen(
      update,
      paymentViews.usdtScreenText(config, rate, visible, now, notice, {
        latestRate,
      }),
      navigationKeyboard(
        [
          [
            {
              text: '✏️ Адрес TRC20',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_USDT_WALLET,
            },
          ],
          [
            {
              text: '💬 Подсказка клиенту',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_NOTE_USDT,
            },
          ],
          [toggle],
          [
            {
              text: '💱 Ввести курс',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_RATE,
            },
            ...(rate === null
              ? []
              : [
                  {
                    text: '⛔ Отозвать курс',
                    callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_RATE_REVOKE,
                  },
                ]),
          ],
          [
            {
              text: '🕘 История курсов',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_RATE_HISTORY,
            },
          ],
        ],
        BOT_CALLBACKS.ADMIN_PAYCFG,
      ),
    );
  }

  private async startPaymentConfigInput(
    update: ParsedBotUpdate,
    user: User,
    field: PaymentInputField,
    method: PaymentMethod,
  ): Promise<BotResponse> {
    const current = await this.paymentConfigs!.getActive(method);
    await this.setPaymentConfigSession(user.id, PAYMENT_INPUT_STATES[field], {
      kind: 'input',
      field,
      method,
      expectedVersion: current?.version ?? 0,
      expiresAt: this.paymentInputDeadline(),
    });
    return this.paymentConfigInputScreen(update, field, method, current);
  }

  private paymentConfigInputScreen(
    update: ParsedBotUpdate,
    field: PaymentInputField,
    method: PaymentMethod,
    current: PaymentMethodConfig | null,
    error?: string,
  ): BotResponse {
    const prompt = PAYMENT_INPUT_PROMPTS[field];
    const optional =
      field === 'cardRecipient' ||
      field === 'cardBankName' ||
      field === 'clientNote';
    const currentValue = current?.[field] ?? null;
    const rows: BotInlineKeyboard['inline_keyboard'] = [];
    if (optional && currentValue !== null) {
      rows.push([
        { text: '🗑 Очистить', callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CLEAR },
      ]);
    }
    rows.push([
      { text: 'Отмена', callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL },
    ]);
    return this.screen(
      update,
      [
        `<b>${paymentViews.METHOD_LABELS[method]} · ${prompt.title}</b>`,
        '',
        ...(error === undefined ? [] : [`❌ ${escapeHtml(error)}`, '']),
        prompt.text,
        '',
        'Ожидание ввода — 10 минут.',
      ].join('\n'),
      { inline_keyboard: rows },
    );
  }

  private async handlePaymentConfigText(
    update: ParsedBotUpdate,
    user: User,
    session: NonNullable<Awaited<ReturnType<BotService['getSession']>>>,
  ): Promise<BotResponse> {
    if (
      update.action.kind !== 'text' ||
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.paymentConfigs === undefined ||
      this.exchangeRates === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    if (update.chatType !== undefined && update.chatType !== 'private') {
      return this.reply(update, BOT_MESSAGES.PRIVATE_CHAT_ONLY);
    }
    const flow = this.record(session.flowData);
    const sensitive =
      session.state === BotSessionState.ADMIN_AWAITING_PAYMENT_CARD_NUMBER ||
      session.state === BotSessionState.ADMIN_AWAITING_PAYMENT_USDT_WALLET;
    if (this.paymentFlowExpired(flow)) {
      // A late message is never treated as a new card number or wallet.
      await this.clearFlow(user.id);
      return {
        ...this.reply(update, BOT_MESSAGES.ADMIN_INPUT_EXPIRED),
        ...(sensitive ? { deleteSourceMessage: true } : {}),
      };
    }
    if (session.state === BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION) {
      return this.reply(
        update,
        'Подтвердите или отмените изменение кнопками на экране.',
      );
    }
    if (session.state === BotSessionState.ADMIN_AWAITING_USDT_RATE) {
      return this.handleRateText(update, user);
    }
    if (session.state === BotSessionState.ADMIN_AWAITING_USDT_RATE_NOTE) {
      return this.handleRateNoteText(update, user, flow!);
    }
    const field = flow?.field as PaymentInputField | undefined;
    const method = flow?.method as PaymentMethod | undefined;
    const expectedVersion = flow?.expectedVersion;
    if (
      field === undefined ||
      !(field in PAYMENT_INPUT_STATES) ||
      (method !== PaymentMethod.BANK_CARD &&
        method !== PaymentMethod.USDT_TRC20) ||
      typeof expectedVersion !== 'number'
    ) {
      await this.clearFlow(user.id);
      return this.reply(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const current = await this.paymentConfigs.getActive(method);
    const text = update.action.text;
    let value: string;
    if (field === 'cardNumber') {
      const result = validateCardNumber(text);
      if (!result.ok) {
        return {
          ...this.paymentConfigInputScreen(
            update,
            field,
            method,
            current,
            CARD_NUMBER_ERROR_MESSAGES[result.error],
          ),
          deleteSourceMessage: true,
        };
      }
      value = result.value;
    } else if (field === 'walletAddress') {
      const result = validateTrc20Address(text);
      if (!result.ok) {
        return {
          ...this.paymentConfigInputScreen(
            update,
            field,
            method,
            current,
            TRC20_ADDRESS_ERROR_MESSAGES[result.error],
          ),
          deleteSourceMessage: true,
        };
      }
      value = result.value;
    } else {
      const limit =
        field === 'clientNote' ? CLIENT_NOTE_MAX_LENGTH : CARD_TEXT_MAX_LENGTH;
      const result = normalizeFreeText(text, limit, field === 'clientNote');
      if (!result.ok) {
        return this.paymentConfigInputScreen(
          update,
          field,
          method,
          current,
          result.error === 'TEXT_EMPTY'
            ? 'Значение не может быть пустым'
            : `Не больше ${limit} символов`,
        );
      }
      value = result.value;
    }
    if (current !== null && current[field] === value) {
      await this.clearFlow(user.id);
      return {
        ...(await this.showPaymentMethodConfig(
          update,
          method,
          field === 'walletAddress'
            ? 'ℹ️ Адрес не изменился — новая версия не создана.'
            : field === 'cardNumber'
              ? 'ℹ️ Номер не изменился — новая версия не создана.'
              : 'ℹ️ Значение не изменилось — новая версия не создана.',
        )),
        ...(sensitive ? { deleteSourceMessage: true } : {}),
      };
    }
    const response = await this.paymentConfigConfirmation(
      update,
      user,
      method,
      field,
      { [field]: value },
      expectedVersion,
      current,
    );
    // The message with the full number / address is removed from the chat.
    return sensitive ? { ...response, deleteSourceMessage: true } : response;
  }

  private async paymentConfigConfirmation(
    update: ParsedBotUpdate,
    user: User,
    method: PaymentMethod,
    field: PaymentInputField,
    patch: PaymentMethodConfigPatch,
    expectedVersion: number,
    current: PaymentMethodConfig | null,
  ): Promise<BotResponse> {
    await this.setPaymentConfigSession(
      user.id,
      BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION,
      {
        kind: 'config',
        field,
        method,
        patch,
        expectedVersion,
        expiresAt: this.paymentInputDeadline(),
      },
    );
    const issued = await this.paymentConfigs!.countIssuedInvoices(method);
    const next = {
      ...(current ?? {}),
      ...patch,
    } as Partial<PaymentMethodConfig>;
    const newValue = patch[field as keyof PaymentMethodConfigPatch];
    let before: string;
    let after: string;
    let title: string;
    if (field === 'cardNumber') {
      title = 'Проверьте новый номер карты';
      before = maskCardNumberLong(current?.cardNumber);
      after = formatCardNumber(String(newValue));
    } else if (field === 'walletAddress') {
      title = 'Проверьте новый адрес TRC20';
      before = current?.walletAddress
        ? `<code>${escapeHtml(current.walletAddress)}</code>`
        : '—';
      after = `\n${paymentViews.walletWithHighlight(String(newValue))}`;
    } else {
      title = `Проверьте: ${PAYMENT_INPUT_PROMPTS[field].title.toLowerCase()}`;
      const old = current?.[field] ?? null;
      before = old === null ? '—' : escapeHtml(old);
      after = newValue === null ? '— (очищено)' : escapeHtml(String(newValue));
    }
    const preview = paymentViews.clientDetailsBlock({
      method,
      cardNumber: next.cardNumber ?? null,
      recipient: next.cardRecipient ?? null,
      bankName: next.cardBankName ?? null,
      walletAddress: next.walletAddress ?? null,
      clientNote: next.clientNote ?? null,
    });
    const hasDetails =
      method === PaymentMethod.BANK_CARD
        ? Boolean(next.cardNumber)
        : Boolean(next.walletAddress);
    return this.screen(
      update,
      [
        `<b>${title}</b>`,
        '',
        `Было: ${before}`,
        `Станет: ${after}`,
        ...(hasDetails ? ['', 'Так клиент увидит реквизиты:', ...preview] : []),
        '',
        ...(current?.enabled === true
          ? []
          : [
              '⚠️ Способ сейчас выключен — клиенты увидят реквизиты после включения.',
              '',
            ]),
        'Новые счета будут выставляться с этими реквизитами.',
        `Уже выставленные счета (${issued} шт.) останутся со старыми.`,
      ].join('\n'),
      {
        inline_keyboard: [
          [
            {
              text: '✅ Сохранить',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CONFIRM,
            },
          ],
          [
            {
              text: '✏️ Ввести заново',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_RETRY,
            },
          ],
          [
            {
              text: 'Отмена',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL,
            },
          ],
        ],
      },
    );
  }

  private async clearOptionalPaymentField(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    const field = flow?.field as PaymentInputField | undefined;
    const method = flow?.method as PaymentMethod | undefined;
    if (
      session === null ||
      !PAYMENT_CONFIG_STATES.has(session.state) ||
      flow?.kind !== 'input' ||
      (field !== 'cardRecipient' &&
        field !== 'cardBankName' &&
        field !== 'clientNote') ||
      (method !== PaymentMethod.BANK_CARD &&
        method !== PaymentMethod.USDT_TRC20) ||
      typeof flow.expectedVersion !== 'number'
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    if (this.paymentFlowExpired(flow)) {
      await this.clearFlow(user.id);
      return this.reply(update, BOT_MESSAGES.ADMIN_INPUT_EXPIRED);
    }
    const current = await this.paymentConfigs!.getActive(method);
    if (current?.[field] === null || current === null) {
      await this.clearFlow(user.id);
      return this.showPaymentMethodConfig(
        update,
        method,
        'ℹ️ Поле уже пустое.',
      );
    }
    return this.paymentConfigConfirmation(
      update,
      user,
      method,
      field,
      { [field]: null },
      flow.expectedVersion,
      current,
    );
  }

  private async togglePaymentMethod(
    update: ParsedBotUpdate,
    user: User,
    method: PaymentMethod,
  ): Promise<BotResponse> {
    const configs = this.paymentConfigs!;
    await this.clearPaymentConfigFlow(user.id);
    const current = await configs.getActive(method);
    if (current?.enabled === true) {
      const [issued, available] = await Promise.all([
        configs.countIssuedInvoices(method),
        configs.getAvailableMethods(),
      ]);
      const lastAvailable = available.length === 1 && available[0] === method;
      await this.setPaymentConfigSession(
        user.id,
        BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION,
        {
          kind: 'config',
          field: 'enabled',
          method,
          patch: { enabled: false },
          expectedVersion: current.version,
          expiresAt: this.paymentInputDeadline(),
        },
      );
      return this.screen(
        update,
        [
          `<b>Выключить: ${paymentViews.METHOD_SHORT_LABELS[method]}?</b>`,
          '',
          `Клиенты не смогут выбрать этот способ. Уже выставленные счета (${issued}) остаются действительными до истечения. Выключить?`,
          ...(lastAvailable
            ? ['', '⚠️ После этого клиенты не смогут оплатить ни один заказ']
            : []),
        ].join('\n'),
        {
          inline_keyboard: [
            [
              {
                text: '⏸ Выключить',
                callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CONFIRM,
              },
            ],
            [
              {
                text: 'Отмена',
                callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL,
              },
            ],
          ],
        },
      );
    }
    if (current === null || !hasRequiredDetails(current)) {
      const message =
        method === PaymentMethod.BANK_CARD
          ? 'Сначала укажите номер карты'
          : 'Сначала укажите адрес кошелька TRC20';
      return {
        ...(await this.showPaymentMethodConfig(
          update,
          method,
          `⚠️ ${message}`,
        )),
        callbackAnswer: message,
      };
    }
    const saved = await this.applyPaymentConfigUpdate(
      update,
      user,
      method,
      { enabled: true },
      current.version,
    );
    if ('response' in saved) return saved.response;
    const rateMissing =
      method === PaymentMethod.USDT_TRC20 &&
      (await this.exchangeRates!.getEffective()) === null;
    return this.showPaymentMethodConfig(
      update,
      method,
      `✅ Способ включён, версия ${saved.version}.${rateMissing ? '\n⚠️ Клиенты увидят USDT после ввода курса.' : ''}`,
    );
  }

  /** Runs `update()` and maps conflicts / validation to a visible screen. */
  private async applyPaymentConfigUpdate(
    update: ParsedBotUpdate,
    user: User,
    method: PaymentMethod,
    patch: PaymentMethodConfigPatch,
    expectedVersion: number,
  ): Promise<
    { version: number; changed: boolean } | { response: BotResponse }
  > {
    try {
      const result = await this.paymentConfigs!.update(
        user,
        method,
        patch,
        expectedVersion,
      );
      return { version: result.config.version, changed: result.changed };
    } catch (error) {
      if (
        error instanceof ConflictException &&
        error.message === 'PAYMENT_CONFIG_CHANGED'
      ) {
        await this.clearPaymentConfigFlow(user.id);
        return {
          response: {
            ...(await this.showPaymentMethodConfig(
              update,
              method,
              `⚠️ ${BOT_MESSAGES.PAYMENT_CONFIG_CHANGED}`,
            )),
            callbackAnswer: BOT_MESSAGES.PAYMENT_CONFIG_CHANGED,
          },
        };
      }
      if (error instanceof BadRequestException) {
        await this.clearPaymentConfigFlow(user.id);
        return {
          response: await this.showPaymentMethodConfig(
            update,
            method,
            `⚠️ ${error.message}`,
          ),
        };
      }
      throw error;
    }
  }

  private async confirmPaymentConfigChange(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION ||
      flow === null
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    if (this.paymentFlowExpired(flow)) {
      await this.clearFlow(user.id);
      return this.reply(update, BOT_MESSAGES.ADMIN_INPUT_EXPIRED);
    }
    const rates = this.exchangeRates!;
    if (flow.kind === 'config') {
      const method = flow.method as PaymentMethod;
      const patch = this.record(flow.patch) as PaymentMethodConfigPatch | null;
      if (
        (method !== PaymentMethod.BANK_CARD &&
          method !== PaymentMethod.USDT_TRC20) ||
        patch === null ||
        typeof flow.expectedVersion !== 'number'
      ) {
        await this.clearFlow(user.id);
        return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
      }
      const saved = await this.applyPaymentConfigUpdate(
        update,
        user,
        method,
        patch,
        flow.expectedVersion,
      );
      if ('response' in saved) return saved.response;
      await this.clearFlow(user.id);
      return this.showPaymentMethodConfig(
        update,
        method,
        saved.changed
          ? `✅ Сохранено, версия ${saved.version}`
          : 'ℹ️ Изменений нет — новая версия не создана.',
      );
    }
    try {
      if (flow.kind === 'rate' && typeof flow.rate === 'string') {
        const created = await rates.setRate(
          user,
          flow.rate,
          typeof flow.note === 'string' ? flow.note : null,
        );
        await this.clearFlow(user.id);
        return this.showPaymentMethodConfig(
          update,
          PaymentMethod.USDT_TRC20,
          `✅ Курс сохранён: 1 USDT = ${paymentViews.formatRate(created.rate)} KGS до ${formatBishkekDate(created.validUntil)}`,
        );
      }
      if (flow.kind === 'rate-keep' && typeof flow.rateId === 'string') {
        const created = await rates.keepCurrent(user, flow.rateId);
        await this.clearFlow(user.id);
        return this.showPaymentMethodConfig(
          update,
          PaymentMethod.USDT_TRC20,
          `✅ Курс ${paymentViews.formatRate(created.rate)} KGS оставлен до ${formatBishkekDate(created.validUntil)}`,
        );
      }
      if (flow.kind === 'rate-revoke' && typeof flow.rateId === 'string') {
        await rates.revoke(user, flow.rateId);
        await this.clearFlow(user.id);
        return this.showPaymentMethodConfig(
          update,
          PaymentMethod.USDT_TRC20,
          '⛔ Курс отозван — клиенты больше не видят USDT. Уже выставленные счета сохраняют свой курс.',
        );
      }
    } catch (error) {
      if (
        error instanceof ConflictException &&
        error.message === 'EXCHANGE_RATE_CHANGED'
      ) {
        await this.clearFlow(user.id);
        return this.showPaymentMethodConfig(
          update,
          PaymentMethod.USDT_TRC20,
          '⚠️ Курс уже изменился — проверьте актуальное значение.',
        );
      }
      throw error;
    }
    await this.clearFlow(user.id);
    return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
  }

  private async cancelPaymentConfigChange(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    await this.clearPaymentConfigFlow(user.id);
    const method =
      flow?.method === PaymentMethod.BANK_CARD ||
      flow?.method === PaymentMethod.USDT_TRC20
        ? flow.method
        : typeof flow?.kind === 'string' && flow.kind.startsWith('rate')
          ? PaymentMethod.USDT_TRC20
          : null;
    return method === null
      ? this.showPaymentConfigOverview(update, 'Изменение отменено.')
      : this.showPaymentMethodConfig(update, method, 'Изменение отменено.');
  }

  private async retryPaymentConfigInput(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION ||
      flow === null
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    if (flow.kind === 'rate') return this.startRateInput(update, user);
    const field = flow.field as PaymentInputField;
    const method = flow.method as PaymentMethod;
    if (
      !(field in PAYMENT_INPUT_STATES) ||
      (method !== PaymentMethod.BANK_CARD &&
        method !== PaymentMethod.USDT_TRC20)
    ) {
      await this.clearFlow(user.id);
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    return this.startPaymentConfigInput(update, user, field, method);
  }

  private async showPaymentConfigHistory(
    update: ParsedBotUpdate,
  ): Promise<BotResponse> {
    const configs = this.paymentConfigs!;
    const rows = await configs.history(10);
    const previous = await Promise.all(
      rows.map((row) =>
        row.version <= 1 ? Promise.resolve(null) : configs.previousVersion(row),
      ),
    );
    return this.screen(
      update,
      paymentViews.historyText(
        rows.map((config, index) => ({
          config,
          previous: previous[index] ?? null,
        })),
      ),
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_PAYCFG),
    );
  }

  private async showRateHistory(update: ParsedBotUpdate): Promise<BotResponse> {
    const rates = await this.exchangeRates!.history(14);
    return this.screen(
      update,
      paymentViews.rateHistoryText(rates, new Date()),
      navigationKeyboard([], BOT_CALLBACKS.ADMIN_PAYCFG_USDT),
    );
  }

  private async startRateInput(
    update: ParsedBotUpdate,
    user: User,
    error?: string,
  ): Promise<BotResponse> {
    await this.setPaymentConfigSession(
      user.id,
      BotSessionState.ADMIN_AWAITING_USDT_RATE,
      { kind: 'rate-input', expiresAt: this.paymentInputDeadline() },
    );
    const now = new Date();
    const current = await this.exchangeRates!.getEffective(now);
    return this.screen(
      update,
      [
        '<b>💱 Курс USDT</b>',
        '',
        ...(error === undefined ? [] : [`❌ ${escapeHtml(error)}`, '']),
        'Отправьте курс: сколько сомов за 1 USDT, например <code>89.5</code>',
        '',
        ...paymentViews.rateBlock(current, now),
        '',
        `Новый курс будет действовать до ${formatBishkekDate(manualRateValidUntil(now))}.`,
      ].join('\n'),
      {
        inline_keyboard: [
          [
            {
              text: 'Отмена',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL,
            },
          ],
        ],
      },
    );
  }

  private async handleRateText(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (update.action.kind !== 'text') {
      return this.reply(update, BOT_MESSAGES.UNKNOWN);
    }
    const parsed = parseManualRate(update.action.text);
    if (!parsed.ok) {
      return this.startRateInput(
        update,
        user,
        MANUAL_RATE_ERROR_MESSAGES[parsed.error],
      );
    }
    await this.setPaymentConfigSession(
      user.id,
      BotSessionState.ADMIN_AWAITING_USDT_RATE_NOTE,
      {
        kind: 'rate-note',
        rate: parsed.value,
        expiresAt: this.paymentInputDeadline(),
      },
    );
    return this.screen(
      update,
      `<b>💱 Курс ${paymentViews.formatRate(parsed.value)} KGS принят</b>\n\nДобавьте комментарий (до ${MANUAL_RATE_NOTE_MAX_LENGTH} символов), например «по мерчантам A, B», или нажмите «Пропустить».`,
      {
        inline_keyboard: [
          [
            {
              text: 'Пропустить',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_RATE_SKIP_NOTE,
            },
          ],
          [
            {
              text: 'Отмена',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL,
            },
          ],
        ],
      },
    );
  }

  private async handleRateNoteText(
    update: ParsedBotUpdate,
    user: User,
    flow: Record<string, unknown>,
  ): Promise<BotResponse> {
    if (update.action.kind !== 'text' || typeof flow.rate !== 'string') {
      await this.clearFlow(user.id);
      return this.reply(update, BOT_MESSAGES.STALE_SCREEN);
    }
    const note = normalizeFreeText(
      update.action.text,
      MANUAL_RATE_NOTE_MAX_LENGTH,
    );
    if (!note.ok) {
      return this.reply(
        update,
        `Комментарий — до ${MANUAL_RATE_NOTE_MAX_LENGTH} символов. Отправьте короче или нажмите «Пропустить».`,
      );
    }
    return this.rateConfirmation(update, user, flow.rate, note.value);
  }

  private async skipRateNote(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    const flow = this.record(session?.flowData);
    if (
      session?.state !== BotSessionState.ADMIN_AWAITING_USDT_RATE_NOTE ||
      typeof flow?.rate !== 'string'
    ) {
      return this.acknowledge(update, BOT_MESSAGES.STALE_SCREEN);
    }
    if (this.paymentFlowExpired(flow)) {
      await this.clearFlow(user.id);
      return this.reply(update, BOT_MESSAGES.ADMIN_INPUT_EXPIRED);
    }
    return this.rateConfirmation(update, user, flow.rate, null);
  }

  private async rateConfirmation(
    update: ParsedBotUpdate,
    user: User,
    rate: string,
    note: string | null,
  ): Promise<BotResponse> {
    await this.setPaymentConfigSession(
      user.id,
      BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION,
      { kind: 'rate', rate, note, expiresAt: this.paymentInputDeadline() },
    );
    const now = new Date();
    const previous = await this.exchangeRates!.getLatest();
    const change =
      previous === null ? null : rateChangePercent(previous.rate, rate);
    const example = calculateUsdtAmount(
      new Prisma.Decimal('1000'),
      new Prisma.Decimal(rate),
      MANUAL_USDT_SETTLEMENT_POLICY,
    );
    return this.screen(
      update,
      [
        '<b>Проверьте новый курс USDT</b>',
        '',
        `Новый курс: 1 USDT = ${paymentViews.formatRate(rate)} KGS`,
        previous === null
          ? 'Предыдущий: курса ещё не было'
          : `Предыдущий: 1 USDT = ${paymentViews.formatRate(previous.rate)} KGS (введён ${formatBishkekDate(previous.createdAt)})`,
        ...(change === null
          ? []
          : [`Изменение: ${change.gt(0) ? '+' : ''}${change.toFixed(2)}%`]),
        `Пример: заказ 1 000 KGS = ${example.toFixed(6)} USDT`,
        `Действует до: ${formatBishkekDate(manualRateValidUntil(now))}`,
        ...(note === null ? [] : [`Комментарий: «${escapeHtml(note)}»`]),
        ...(change !== null && change.abs().gt(MANUAL_RATE_WARNING_PERCENT)
          ? [
              '',
              `⚠️ Курс изменился на ${change.abs().toFixed(1)}% — проверьте, нет ли опечатки`,
            ]
          : []),
        '',
        'Уже выставленные счета сохранят свой курс.',
      ].join('\n'),
      {
        inline_keyboard: [
          [
            {
              text: '✅ Сохранить',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CONFIRM,
            },
          ],
          [
            {
              text: '✏️ Ввести заново',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_RETRY,
            },
          ],
          [
            {
              text: 'Отмена',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL,
            },
          ],
        ],
      },
    );
  }

  /**
   * «✅ Оставить <курс>»: always shows the rate that is effective now, so a
   * button from yesterday's reminder never applies an old value.
   */
  private async startRateKeep(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const now = new Date();
    const current = await this.exchangeRates!.getEffective(now);
    if (current === null) {
      await this.clearPaymentConfigFlow(user.id);
      return this.showPaymentMethodConfig(
        update,
        PaymentMethod.USDT_TRC20,
        '⚠️ Действующего курса нет — введите новый курс.',
      );
    }
    await this.setPaymentConfigSession(
      user.id,
      BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION,
      {
        kind: 'rate-keep',
        rateId: current.id,
        expiresAt: this.paymentInputDeadline(),
      },
    );
    const rate = paymentViews.formatRate(current.rate);
    return this.screen(
      update,
      [
        '<b>Оставить текущий курс?</b>',
        '',
        `Курс: 1 USDT = ${rate} KGS (введён ${formatBishkekDate(current.createdAt)})`,
        `Новая запись будет действовать до ${formatBishkekDate(manualRateValidUntil(now))}.`,
      ].join('\n'),
      {
        inline_keyboard: [
          [
            {
              text: `✅ Оставить ${rate}`,
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CONFIRM,
            },
          ],
          [
            {
              text: '💱 Ввести новый курс',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_RATE,
            },
          ],
          [
            {
              text: 'Отмена',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL,
            },
          ],
        ],
      },
    );
  }

  private async startRateRevoke(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const current = await this.exchangeRates!.getEffective();
    if (current === null) {
      await this.clearPaymentConfigFlow(user.id);
      return this.showPaymentMethodConfig(
        update,
        PaymentMethod.USDT_TRC20,
        'ℹ️ Действующего курса нет.',
      );
    }
    await this.setPaymentConfigSession(
      user.id,
      BotSessionState.ADMIN_PAYMENT_CONFIG_CONFIRMATION,
      {
        kind: 'rate-revoke',
        rateId: current.id,
        expiresAt: this.paymentInputDeadline(),
      },
    );
    return this.screen(
      update,
      `<b>Отозвать курс ${paymentViews.formatRate(current.rate)} KGS?</b>\n\nUSDT сразу пропадёт у клиентов. Уже выставленные счета сохранят свой курс до истечения.`,
      {
        inline_keyboard: [
          [
            {
              text: '⛔ Отозвать',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CONFIRM,
            },
          ],
          [
            {
              text: 'Отмена',
              callback_data: BOT_CALLBACKS.ADMIN_PAYCFG_CANCEL,
            },
          ],
        ],
      },
    );
  }

  /** «реквизиты счёта: версия 2 (сейчас действует версия 3)». */
  private async invoiceDetailsVersionLine(
    snapshot: PaymentDetailsView,
  ): Promise<string> {
    if (snapshot.configVersion === null || snapshot.method === null) {
      return 'Реквизиты счёта: из настроек окружения (до версионирования)';
    }
    const active = await this.paymentConfigs?.getActive(snapshot.method);
    if (active === null || active === undefined) {
      return `Реквизиты счёта: версия ${snapshot.configVersion}`;
    }
    return active.version === snapshot.configVersion
      ? `Реквизиты счёта: версия ${snapshot.configVersion} (действующая)`
      : `Реквизиты счёта: версия ${snapshot.configVersion} (сейчас действует версия ${active.version})`;
  }

  private async handlePhoto(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state === BotSessionState.AWAITING_PAYMENT_EVIDENCE &&
      session.orderId !== null
    ) {
      return this.handlePaymentEvidenceFile(update, user, session);
    }
    return this.reply(update, BOT_MESSAGES.UNKNOWN);
  }

  private getSession(userId: string) {
    return this.prisma.botSession.findFirst({
      where: { userId, expiresAt: { gt: new Date() } },
    });
  }

  private async setSession(
    userId: string,
    state: BotSessionState,
    orderId?: string,
    returnState?: BotSessionState,
    flowData?: unknown,
  ): Promise<void> {
    await this.prisma.botSession.upsert({
      where: { userId },
      create: {
        userId,
        state,
        orderId: orderId ?? null,
        returnState: returnState ?? null,
        flowData:
          flowData === undefined
            ? Prisma.JsonNull
            : (flowData as Prisma.InputJsonValue),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
      update: {
        state,
        orderId: orderId ?? null,
        returnState: returnState ?? null,
        flowData:
          flowData === undefined
            ? Prisma.JsonNull
            : (flowData as Prisma.InputJsonValue),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        version: { increment: 1 },
      },
    });
  }

  private async clearSession(userId: string): Promise<void> {
    await this.prisma.botSession.deleteMany({ where: { userId } });
  }

  private async restoreSessionAfterCancel(userId: string): Promise<void> {
    const session = await this.getSession(userId);
    if (session === null || session.orderId === null) return;
    await this.setSession(
      userId,
      session.returnState ?? BotSessionState.AWAITING_DOCUMENT,
      session.orderId,
      undefined,
      this.orderFlowData(session.flowData),
    );
  }

  private async setAdminFlow(
    userId: string,
    state:
      | typeof BotSessionState.ADMIN_TARIFF_WIZARD
      | typeof BotSessionState.ADMIN_PRICING_INPUT
      | typeof BotSessionState.ADMIN_PRICING_PUBLISH_CONFIRMATION,
    flowData: Record<string, unknown> | TariffWizardData,
  ): Promise<void> {
    await this.prisma.botSession.upsert({
      where: { userId },
      create: {
        userId,
        state,
        flowData: flowData as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
      update: {
        state,
        orderId: null,
        returnState: null,
        flowData: flowData as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        version: { increment: 1 },
      },
    });
  }

  private async clearFlow(userId: string): Promise<void> {
    await this.prisma.botSession.updateMany({
      where: { userId },
      data: {
        state: BotSessionState.IDLE,
        orderId: null,
        returnState: null,
        flowData: Prisma.JsonNull,
        version: { increment: 1 },
      },
    });
  }

  private async requireTariffWizard(
    userId: string,
    step: TariffWizardData['step'],
  ) {
    const session = await this.getSession(userId);
    if (session?.state !== BotSessionState.ADMIN_TARIFF_WIZARD) {
      throw new ConflictException('Tariff wizard is stale');
    }
    const data = this.tariffWizardData(session.flowData);
    if (data.step !== step)
      throw new ConflictException('Tariff wizard is stale');
    return session;
  }

  private tariffWizardData(value: unknown): TariffWizardData {
    const data = this.record(value);
    const code = Object.values(TariffCode).find((item) => item === data?.code);
    const steps = new Set<TariffWizardData['step']>([
      'name',
      'description',
      'price',
      'drawings',
      'drawingCount',
      'validFrom',
      'preview',
      'reschedule',
      'reschedulePreview',
    ]);
    if (
      code === undefined ||
      typeof data?.step !== 'string' ||
      !steps.has(data.step as TariffWizardData['step'])
    ) {
      throw new ConflictException('Tariff wizard is stale');
    }
    return data as unknown as TariffWizardData;
  }

  private record(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private orderFlowData(value: unknown): OrderFlowData {
    const data = this.record(value);
    if (data === null) return {};
    const categories = Array.isArray(data.categories)
      ? data.categories.filter((category): category is ContentCategory =>
          Object.values(ContentCategory).includes(category as ContentCategory),
        )
      : undefined;
    return {
      ...(typeof data.analysisId === 'string'
        ? { analysisId: data.analysisId }
        : {}),
      ...(categories === undefined ? {} : { categories }),
      ...(typeof data.categoryIndex === 'number' &&
      Number.isSafeInteger(data.categoryIndex)
        ? { categoryIndex: data.categoryIndex }
        : {}),
    };
  }

  private pricingContains(rules: unknown, tariffVersionId: string): boolean {
    const value = this.record(rules);
    const prices = this.record(value?.tariffPricesByVersion);
    return prices !== null && tariffVersionId in prices;
  }

  private orderStatus(status: string): string {
    return (
      (
        {
          CREATED: 'Черновик',
          CONFIGURING: 'Настраивается',
          AWAITING_PAYMENT: 'Ожидает оплату',
          PAID: 'Оплачен',
          WAITING_FOR_HANDWRITING: 'Ожидает готовности шрифта',
          QUEUED: 'В очереди',
          IN_PRODUCTION: 'В работе',
          READY: 'Готов',
          COMPLETED: 'Завершён',
          EXPIRED: 'Истёк',
          CANCELLED: 'Отменён',
        } as Record<string, string>
      )[status] ?? 'Статус обновляется'
    );
  }

  private orderNextStep(
    summary: {
      status: string;
      fileName: string | null;
      analysisStatus: string | null;
    },
    pricing: {
      quote: { totalKgs: Prisma.Decimal; expiresAt: Date } | null;
      capacityReview: boolean;
      readyForPricing: boolean;
    } = { quote: null, capacityReview: false, readyForPricing: false },
  ): string {
    if (summary.status === 'CREATED' || summary.status === 'CONFIGURING') {
      if (pricing.capacityReview)
        return 'Следующий шаг: срок на ручной проверке администратором. Мы сообщим решение.';
      if (pricing.quote !== null)
        return `Следующий шаг: подтвердить расчёт (${formatKgs(pricing.quote.totalKgs)}, действует до ${formatBishkekDate(pricing.quote.expiresAt)}).`;
      if (pricing.readyForPricing)
        return 'Следующий шаг: рассчитать стоимость — все параметры заданы.';
    }
    if (summary.status === 'CANCELLED') return 'Заказ отменён.';
    if (summary.status === 'COMPLETED') return 'Заказ завершён.';
    if (summary.status === 'READY')
      return 'Следующий шаг: согласовать выдачу и подтвердить получение.';
    if (summary.status === 'AWAITING_PAYMENT')
      return 'Следующий шаг: оплатить выставленный счёт.';
    if (summary.status === 'WAITING_FOR_HANDWRITING')
      return 'Следующий шаг: дождаться готовности собственного шрифта.';
    if (summary.status === 'PAID')
      return 'Следующий шаг: подготавливаем постановку в производство.';
    if (summary.status === 'QUEUED')
      return 'Следующий шаг: заказ находится в производственной очереди.';
    if (summary.status === 'IN_PRODUCTION')
      return 'Следующий шаг: дождаться завершения производства.';
    if (summary.status === 'EXPIRED')
      return 'Срок расчёта истёк. Продолжите оформление для нового расчёта.';
    if (summary.fileName === null)
      return 'Следующий шаг: продолжить оформление и загрузить DOCX.';
    if (
      summary.analysisStatus === 'PENDING' ||
      summary.analysisStatus === 'PROCESSING'
    ) {
      return 'Следующий шаг: дождаться анализа DOCX и обновить статус.';
    }
    if (summary.analysisStatus === 'FAILED')
      return 'Следующий шаг: заменить DOCX и повторить анализ.';
    if (summary.analysisStatus === 'COMPLETED')
      return 'Следующий шаг: продолжить выбор параметров и расчёт.';
    return 'Следующий шаг: проверить документ и продолжить оформление.';
  }

  private knownErrorResponse(
    update: ParsedBotUpdate,
    user: User,
    error: unknown,
  ): BotResponse | null {
    let errorCode: string;
    let title: string;
    let description: string;
    let recoveryRows: BotInlineKeyboard['inline_keyboard'] = [];
    const safeCode =
      error instanceof Error && /^[A-Z][A-Z0-9_:-]{2,100}$/u.test(error.message)
        ? error.message
        : null;
    const catalogErrors: Record<
      string,
      { title: string; description: string; action?: BotInlineButton }
    > = {
      PUBLISHED_PRICING_REQUIRED: {
        title: 'Стартовый каталог ещё не применён',
        description: 'Сначала примените стартовый каталог и прайс.',
        action: {
          text: '🛠 Применить catalog release',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_PREVIEW,
        },
      },
      CATALOG_RELEASE_MARKER_MISSING: {
        title: 'Catalog release не применён',
        description: 'Стартовый catalog release отсутствует в этой базе.',
        action: {
          text: '🛠 Применить catalog release',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_PREVIEW,
        },
      },
      CATALOG_RELEASE_DRIFTED: {
        title: 'Catalog release требует восстановления',
        description: 'Данные отличаются от утверждённого release.',
        action: {
          text: '🛠 Показать diff и восстановить',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_PREVIEW,
        },
      },
      CATALOG_RELEASE_CHECKSUM_CONFLICT: {
        title: 'Конфликт catalog release',
        description:
          'Release marker повреждён или относится к другой сборке. Автоматическое изменение остановлено.',
        action: {
          text: '🩺 Открыть диагностику',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_DIAGNOSTICS,
        },
      },
      CATALOG_POST_COMMIT_VISIBILITY_FAILED: {
        title: 'Позиция сохранена, но пока не видна клиенту',
        description:
          'Публикация завершилась, но контрольный клиентский запрос не увидел позицию. Повторите проверку.',
        action: {
          text: '🔄 Проверить каталог',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG_READINESS,
        },
      },
      OPERATION_ID_PAYLOAD_CONFLICT: {
        title: 'Повторено старое действие',
        description:
          'Идентификатор операции уже использован с другими данными. Начните новый мастер.',
        action: {
          text: '📄 Открыть каталог',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG,
        },
      },
      CATALOG_RELEASE_INSPECTION_FAILED: {
        title: 'Не удалось проверить catalog release',
        description:
          'Данные каталога нельзя прочитать или проверить. Изменения не выполнялись.',
        action: {
          text: '🩺 Открыть диагностику',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_DIAGNOSTICS,
        },
      },
      CATALOG_RELEASE_FAILED: {
        title: 'Catalog release не выполнен',
        description:
          'Применение release остановлено, транзакция откатилась. Подробный код — в диагностике.',
        action: {
          text: '🩺 Открыть диагностику',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG_RELEASE_DIAGNOSTICS,
        },
      },
      CATALOG_DRAFT_NOT_FOUND: {
        title: 'Черновик уже опубликован или отменён',
        description:
          'Позиция не сохранена. Начните создание заново — бот предложит актуальный вариант.',
        action: {
          text: '📄 Открыть каталог',
          callback_data: BOT_CALLBACKS.ADMIN_CATALOG,
        },
      },
      CATALOG_UNRELATED_DRAFT_REQUIRED: {
        title: 'Есть незавершённый черновик',
        description:
          'Сначала проверьте общий diff черновика. Чужие изменения не будут опубликованы автоматически.',
        action: {
          text: '📝 Открыть черновик',
          callback_data: BOT_CALLBACKS.ADMIN_PRICING_DRAFT,
        },
      },
    };
    // Machine codes thrown by capacity.reserve()/pricingApplication.createQuote():
    // each one gets a concrete reason and the action that resolves it.
    const orderPricingErrors: Record<
      string,
      { title: string; description: string; action?: BotInlineButton }
    > = {
      ORDER_DEADLINE_REQUIRED: {
        title: 'Не выбран срок или срочность',
        description:
          'Укажите желаемый срок — бот проверит очередь и рассчитает стоимость.',
        action: {
          text: '📅 Указать срок',
          callback_data: BOT_CALLBACKS.ORDER_BACK_DEADLINE,
        },
      },
      CAPACITY_RESERVATION_EXPIRED: {
        title: 'Срок нужно перепроверить',
        description:
          'Резерв времени в очереди истёк или изменился. Проверьте срок ещё раз — параметры заказа сохранены.',
        action: {
          text: '🔄 Проверить срок',
          callback_data: BOT_CALLBACKS.ORDER_CALCULATE,
        },
      },
      CAPACITY_ESTIMATE_INCOMPLETE: {
        title: 'Срок нужно перепроверить',
        description:
          'Не удалось завершить оценку загрузки. Проверьте срок ещё раз — параметры заказа сохранены.',
        action: {
          text: '🔄 Проверить срок',
          callback_data: BOT_CALLBACKS.ORDER_CALCULATE,
        },
      },
      PRICING_UNAVAILABLE: {
        title: 'Расчёт временно недоступен',
        description:
          'Действующий прайс не опубликован. Мы сообщили владельцу сервиса; заказ сохранён.',
        action: { text: '📞 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT },
      },
      EXPRESS_PRICING_UNAVAILABLE: {
        title: 'Express недоступен',
        description:
          'Коэффициент Express не опубликован. Можно продолжить с обычным сроком.',
        action: {
          text: 'Продолжить с обычным сроком',
          callback_data: BOT_CALLBACKS.ORDER_URGENCY_STANDARD,
        },
      },
      DRAWING_ASSESSMENT_INCOMPLETE: {
        title: 'Ждём оценку рисунков',
        description:
          'Расчёт появится, когда администратор подтвердит каждый рисунок.',
        action: {
          text: '🔄 Проверить оценку',
          callback_data: BOT_CALLBACKS.ORDER_STATUS,
        },
      },
      ORDER_TARIFF_UNAVAILABLE: {
        title: 'Тариф больше недоступен',
        description:
          'Выбранная версия тарифа снята с публикации. Выберите актуальный тариф.',
        action: {
          text: '💳 Выбрать тариф',
          callback_data: BOT_CALLBACKS.ORDER_CHANGE_TARIFF,
        },
      },
      ORDER_MEDIA_UNAVAILABLE: {
        title: 'Носитель больше недоступен',
        description: 'Выбранный носитель отключён. Выберите доступный вариант.',
        action: {
          text: '📄 Выбрать носитель',
          callback_data: BOT_CALLBACKS.ORDER_BACK_MEDIA,
        },
      },
      ORDER_HANDWRITING_UNAVAILABLE: {
        title: 'Шрифт больше недоступен',
        description:
          'Выбранный шрифт сейчас нельзя использовать. Выберите другой.',
        action: {
          text: '✍️ Выбрать шрифт',
          callback_data: BOT_CALLBACKS.ORDER_CHANGE_HANDWRITING,
        },
      },
      ORDER_TOOLS_UNAVAILABLE: {
        title: 'Инструмент больше недоступен',
        description:
          'Один из выбранных инструментов отключён. Выберите инструменты заново.',
        action: {
          text: '🖊 Выбрать инструменты',
          callback_data: BOT_CALLBACKS.ORDER_CHANGE_TOOLS,
        },
      },
      ORDER_CHANGED: {
        title: 'Заказ изменился',
        description:
          'Пока шёл расчёт, параметры заказа обновились. Откройте заказ — бот покажет актуальный шаг.',
        action: {
          text: '📦 Открыть заказ',
          callback_data: BOT_CALLBACKS.ORDER_STATUS,
        },
      },
    };
    const paymentReviewErrors: Record<
      string,
      { title: string; description: string; action?: BotInlineButton }
    > = {
      [PAYMENT_SELF_REVIEW_FORBIDDEN]: {
        title: 'Нельзя проверить свою оплату',
        description:
          this.paymentSelfReviewPolicy === 'FORBID'
            ? 'Этот заказ создан с вашего аккаунта. Самопроверка оплат отключена настройкой <code>PAYMENT_SELF_REVIEW_POLICY=FORBID</code>.'
            : 'Этот заказ создан с вашего аккаунта. Откройте платёж заново и подтвердите решение на экране самопроверки.',
        action: {
          text: '💳 Проверка оплат',
          callback_data: BOT_CALLBACKS.ADMIN_PAYMENTS,
        },
      },
    };
    if (safeCode === 'PRICING_UNAVAILABLE') {
      void this.catalogReadiness?.reconcile().catch(() => undefined);
    }
    const catalogError =
      safeCode === null
        ? undefined
        : (catalogErrors[safeCode] ??
          orderPricingErrors[safeCode] ??
          paymentReviewErrors[safeCode]);
    if (catalogError !== undefined) {
      errorCode = safeCode ?? 'BOT_CATALOG_ERROR';
      title = catalogError.title;
      description = catalogError.description;
      recoveryRows =
        catalogError.action === undefined ? [] : [[catalogError.action]];
    } else if (error instanceof TelegramFileUnavailableError) {
      errorCode = 'TELEGRAM_FILE_UNAVAILABLE';
      title = 'Не удалось скачать файл из Telegram';
      description =
        'Связь с Telegram прервалась, файл до нас не дошёл. Ничего заново заполнять не нужно — отправь этот же файл ещё раз прямо сюда.';
    } else if (error instanceof BadRequestException) {
      errorCode = 'BOT_INVALID_INPUT';
      title = 'Проверьте введённые данные';
      const pricingValidation =
        user.role === UserRole.ADMIN
          ? this.pricingValidationMessage(error.message)
          : null;
      description =
        pricingValidation ??
        'Значение не прошло проверку. Исправьте его и повторите действие.';
      if (pricingValidation !== null) {
        recoveryRows = [
          [
            {
              text: '🧾 Открыть черновик прайса',
              callback_data: BOT_CALLBACKS.ADMIN_PRICING_DRAFT,
            },
          ],
        ];
      }
    } else if (error instanceof NotFoundException) {
      errorCode = 'BOT_ENTITY_NOT_FOUND';
      title = 'Объект уже недоступен';
      description =
        'Экран устарел или объект был изменён. Откройте актуальный список.';
    } else if (error instanceof ConflictException) {
      errorCode = 'BOT_STATE_CONFLICT';
      title = 'Состояние изменилось';
      description =
        'Действие не выполнено. Обновите экран и проверьте актуальные данные.';
      if (user.role === UserRole.ADMIN) {
        // Fixed service strings without personal data: show the reason and
        // its code so the administrator knows what to fix.
        description += `\n\nПричина: <code>${escapeHtml(productionErrorCode(error))}</code>\n${escapeHtml(error.message)}`;
      }
    } else if (error instanceof ForbiddenException) {
      errorCode = 'BOT_ACCESS_DENIED';
      title = 'Недостаточно прав';
      description = 'Запрошенное действие недоступно.';
    } else if (error instanceof ServiceUnavailableException) {
      errorCode = 'BOT_FEATURE_UNAVAILABLE';
      title = 'Функция пока недоступна';
      description =
        'Этот способ оплаты или действие ещё не настроено владельцем сервиса. Выберите другой доступный вариант или обратитесь в поддержку.';
    } else {
      return null;
    }
    const requestId = this.requestId(update.updateId);
    this.logger.warn(
      {
        updateId: update.updateId.toString(),
        errorCode,
        requestId,
        // Conflict and forbidden messages are fixed service strings without
        // personal data: the only way to tell which branch fired from a
        // support reference like HW-74TPLC.
        ...(error instanceof ConflictException ||
        error instanceof ForbiddenException
          ? { errorMessage: error.message }
          : {}),
        ...(error instanceof TelegramFileUnavailableError
          ? { causeCode: error.code }
          : {}),
      },
      'Telegram action rejected',
    );
    const adminReference =
      user.role === UserRole.ADMIN
        ? `\n\nКод обращения: <code>${requestId}</code>`
        : '';
    return this.screen(
      update,
      `<b>⚠️ ${title}</b>\n\n${description}${adminReference}`,
      navigationKeyboard(recoveryRows),
    );
  }

  private pricingValidationMessage(message: string): string | null {
    if (message.includes('quoteValidityMinutes')) {
      return 'Не настроен срок действия расчёта. Откройте черновик, нажмите «Настроить срок расчёта» и отправьте целое количество минут от 1 до 43200.';
    }
    if (
      message.includes('roundingPolicy') ||
      message.includes('rounding mode') ||
      message.includes('rounding scale')
    ) {
      return 'Не настроено округление. Откройте черновик и выберите один из вариантов HALF_UP или UP.';
    }
    if (message.includes('at least one tariff price')) {
      return 'В черновике нет версии тарифа. Добавьте действующую версию тарифа кнопкой и повторите проверку.';
    }
    if (message.includes('inactive tariff')) {
      return 'Черновик ссылается на неактивный тариф. Активируйте тариф либо удалите его версию из черновика.';
    }
    if (message.includes('Tariff prices do not match')) {
      return 'Цена версии тарифа изменилась или правило устарело. Удалите версию из черновика и добавьте её заново.';
    }
    if (message.includes('unknown tariff versions')) {
      return 'Черновик содержит удалённую или недоступную версию тарифа. Удалите устаревшее правило.';
    }
    if (message.includes('unknown drawing rule')) {
      return 'Черновик содержит неподдерживаемое правило чертежа. Откройте доплаты за чертежи и исправьте правило.';
    }
    if (message.includes('unknown tool')) {
      return 'Черновик ссылается на неактивный или удалённый инструмент. Активируйте его в каталоге либо удалите правило доплаты.';
    }
    if (message.includes('unknown media type')) {
      return 'Черновик ссылается на неактивный или удалённый носитель. Активируйте его в каталоге либо удалите правило доплаты.';
    }
    if (message.includes('unknown handwriting profile')) {
      return 'Черновик ссылается на неактивный или удалённый профиль почерка. Активируйте профиль либо удалите правило.';
    }
    if (message.includes('System handwriting profiles are incomplete')) {
      return 'Inter или Montserrat не готовы: проверьте активный системный профиль и его asset перед публикацией.';
    }
    if (message.includes('System handwriting pricing rule is missing')) {
      return 'Для Inter и Montserrat нужны явные коэффициенты. Настройте оба правила в разделе коэффициентов почерка.';
    }
    return null;
  }

  private screen(
    update: ParsedBotUpdate,
    text: string,
    keyboard?: BotInlineKeyboard,
  ): BotResponse {
    return {
      chatId: update.chatId,
      text,
      keyboard,
      parseMode: 'HTML',
      presentation: 'screen',
      ...(update.action.kind === 'callback' ? { callbackAnswer: '' } : {}),
    };
  }

  private reply(update: ParsedBotUpdate, text: string): BotResponse {
    if (text === BOT_MESSAGES.STALE_SCREEN) return this.staleFlowScreen(update);
    return {
      chatId: update.chatId,
      text,
      ...(update.action.kind === 'callback' ? { callbackAnswer: '' } : {}),
    };
  }

  private async urgencyResponse(update: ParsedBotUpdate): Promise<BotResponse> {
    const snapshot = await this.catalogQuery?.getPricingRulesSnapshot();
    const rules = this.record(snapshot?.published?.rules);
    const urgencyCoefficients = this.record(rules?.urgencyCoefficients);
    const expressCoefficient = urgencyCoefficients?.EXPRESS;
    return this.screen(
      update,
      `<b>Оформление · срочность</b>\n\nВыберите класс обработки для указанной даты. Срок будет подтверждён только после проверки текущей очереди.${typeof expressCoefficient === 'string' ? `\n\nExpress: коэффициент ×${escapeHtml(expressCoefficient)}.` : '\n\nExpress пока не опубликован владельцем; обычная обработка продолжает работать.'}`,
      navigationKeyboard(
        [
          [
            {
              text: 'Продолжить с обычным сроком',
              callback_data: BOT_CALLBACKS.ORDER_URGENCY_STANDARD,
            },
          ],
          ...(typeof expressCoefficient === 'string'
            ? [
                [
                  {
                    text: `⚡ Express · ×${expressCoefficient.replace('.', ',')}`,
                    callback_data: BOT_CALLBACKS.ORDER_URGENCY_EXPRESS,
                  },
                ],
              ]
            : []),
          [
            {
              text: '✖️ Отменить',
              callback_data: BOT_CALLBACKS.ORDER_CANCEL,
            },
          ],
        ],
        BOT_CALLBACKS.ORDER_BACK_DEADLINE,
      ),
    );
  }

  private async mediaResponse(update: ParsedBotUpdate): Promise<BotResponse> {
    const media = (await this.catalogQuery?.listPricedMediaTypes()) ?? [];
    const rows: BotInlineKeyboard['inline_keyboard'] = media.flatMap((item) =>
      item.kind === null
        ? []
        : [
            [
              {
                text: `${item.displayName} · ${surchargeLabel(item.priceKgs)}`,
                callback_data: `order:media:${item.id}`,
              },
            ],
          ],
    );
    return this.screen(
      update,
      rows.length === 0
        ? '<b>Оформление сохранено</b>\n\nРаздел носителей временно настраивается. Выбранный тариф и черновик не потеряны.'
        : `<b>Оформление · носитель</b>\n\n${BOT_MESSAGES.ORDER_MEDIA}\n\nПоказываются только активные варианты с заданным типом и опубликованной ценой. Носитель клиента нужно передать до производства.`,
      navigationKeyboard(
        [
          ...rows,
          ...(rows.length === 0
            ? [
                [
                  {
                    text: '🔄 Проверить снова',
                    callback_data: BOT_CALLBACKS.NEW_ORDER,
                  },
                ],
                [
                  {
                    text: '📞 Поддержка',
                    callback_data: BOT_CALLBACKS.SUPPORT,
                  },
                ],
              ]
            : []),
          [
            {
              text: '✖️ Отменить',
              callback_data: BOT_CALLBACKS.ORDER_CANCEL,
            },
          ],
        ],
        BOT_CALLBACKS.ORDER_BACK_URGENCY,
      ),
    );
  }

  private acknowledge(update: ParsedBotUpdate, text: string): BotResponse {
    if (text === BOT_MESSAGES.STALE_SCREEN) return this.staleFlowScreen(update);
    return { chatId: update.chatId, callbackAnswer: text };
  }

  private staleFlowScreen(update: ParsedBotUpdate): BotResponse {
    return {
      ...this.screen(
        update,
        '<b>Данные обновлены</b>\n\nПредыдущий шаг уже завершён. Продолжи с актуального экрана или вернись в главное меню.',
        navigationKeyboard([], BOT_CALLBACKS.HOME),
      ),
      presentation: 'new-screen',
      callbackAnswer: 'Данные обновлены',
      deactivateSource: true,
    };
  }

  private isRateLimited(telegramId: bigint): boolean {
    const now = Date.now();
    const current = this.rateLimits.get(telegramId);

    if (current === undefined || current.resetAt <= now) {
      if (
        current === undefined &&
        this.rateLimits.size >= RATE_LIMIT_MAX_USERS
      ) {
        for (const [userId, entry] of this.rateLimits) {
          if (entry.resetAt <= now) {
            this.rateLimits.delete(userId);
          }
        }

        if (this.rateLimits.size >= RATE_LIMIT_MAX_USERS) {
          return true;
        }
      }

      this.rateLimits.set(telegramId, {
        count: 1,
        resetAt: now + RATE_LIMIT_WINDOW_MS,
      });
      return false;
    }

    current.count += 1;
    return current.count > RATE_LIMIT_MAX_UPDATES;
  }

  private async claimUpdate(updateId: bigint): Promise<boolean> {
    try {
      await this.prisma.processedTelegramUpdate.create({
        data: { updateId },
      });
      return true;
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }
    }

    const staleBefore = new Date(Date.now() - PROCESSING_LEASE_MS);
    const retry = await this.prisma.processedTelegramUpdate.updateMany({
      where: {
        updateId,
        attempts: { lt: MAX_PROCESSING_ATTEMPTS },
        OR: [
          { status: TelegramUpdateStatus.FAILED },
          {
            status: TelegramUpdateStatus.PROCESSING,
            updatedAt: { lt: staleBefore },
          },
        ],
      },
      data: {
        status: TelegramUpdateStatus.PROCESSING,
        attempts: { increment: 1 },
        lastErrorCode: null,
        processedAt: null,
      },
    });

    return retry.count === 1;
  }

  private async markProcessed(updateId: bigint): Promise<void> {
    await this.prisma.processedTelegramUpdate.updateMany({
      where: { updateId, status: TelegramUpdateStatus.PROCESSING },
      data: {
        status: TelegramUpdateStatus.PROCESSED,
        processedAt: new Date(),
        lastErrorCode: null,
      },
    });
  }

  private async markFailed(updateId: bigint, errorCode: string): Promise<void> {
    await this.prisma.processedTelegramUpdate.updateMany({
      where: { updateId, status: TelegramUpdateStatus.PROCESSING },
      data: {
        status: TelegramUpdateStatus.FAILED,
        lastErrorCode: errorCode,
      },
    });
  }
}
