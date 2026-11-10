import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { User } from '../../generated/prisma/client.js';
import {
  BotSessionState,
  HandwritingProfileStatus,
  OrderMediaType,
  OrderUrgency,
  TelegramUpdateStatus,
  UserRole,
  TariffCode,
  ToolType,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { DocumentProcessingService } from '../document-processing/document-processing.service.js';
import { PricingConfigurationService } from '../pricing/pricing-configuration.service.js';
import { CatalogAdminService } from '../catalog/catalog-admin.service.js';
import { CompilationApplicationService } from '../compiler/compilation-application.service.js';
import { CompilerResourcesService } from '../compiler/compiler-resources.service.js';
import { ProductionQueueService } from '../production/production-queue.service.js';
import { ProductionApplicationService } from '../production/production-application.service.js';
import { ProductionCompilerService } from '../production/production-compiler.service.js';
import { ProductionRunService } from '../production/production-run.service.js';
import type { OperatorChecklist } from '../production/production.types.js';
import { ArchiveApplicationService } from '../archive/archive-application.service.js';
import { DeliveryApplicationService } from '../delivery/delivery-application.service.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import type { TelegramProfileInput } from '../users/users.types.js';
import { BOT_CALLBACKS, BOT_MESSAGES } from './bot.constants.js';
import { TelegramAdminGuard } from './guards/telegram-admin.guard.js';
import { createAdminMenu } from './keyboards/admin-menu.keyboard.js';
import { TelegramFileClient } from './telegram-file.client.js';
import {
  createMainMenu,
  type BotInlineKeyboard,
} from './keyboards/main-menu.keyboard.js';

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
    }
  | { kind: 'callback'; data: string };

interface ParsedBotUpdate {
  updateId: bigint;
  chatId: string;
  profile: TelegramProfileInput;
  action: IncomingBotAction;
}

export interface BotResponse {
  chatId: string;
  text?: string;
  keyboard?: BotInlineKeyboard;
  callbackAnswer?: string;
  document?: { body: Buffer | Readable; filename: string };
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

class InvalidTelegramUpdateError extends Error {}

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
      if (
        typeof document.file_id !== 'string' ||
        typeof document.file_name !== 'string' ||
        typeof document.mime_type !== 'string'
      ) {
        throw new InvalidTelegramUpdateError('Invalid document metadata');
      }
      action = {
        kind: 'document',
        fileId: document.file_id,
        fileName: document.file_name,
        mimeType: document.mime_type,
        fileSize: readSafeInteger(document.file_size, 'document size'),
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

    return {
      updateId,
      chatId: String(chatId),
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

    return {
      updateId,
      chatId: profile.telegramId.toString(),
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
    @Optional() private readonly compilations?: CompilationApplicationService,
    @Optional() private readonly compilerResources?: CompilerResourcesService,
    @Optional() private readonly productionQueue?: ProductionQueueService,
    @Optional()
    private readonly productionApplication?: ProductionApplicationService,
    @Optional() private readonly productionCompiler?: ProductionCompilerService,
    @Optional() private readonly productionRuns?: ProductionRunService,
    @Optional() private readonly archives?: ArchiveApplicationService,
    @Optional() private readonly deliveries?: DeliveryApplicationService,
  ) {
    this.documentMaxSize =
      config?.get('DOCUMENT_MAX_SIZE_BYTES', { infer: true }) ?? 20_000_000;
  }

  private readonly documentMaxSize: number;

  async process(update: unknown): Promise<BotResponse | null> {
    const updateId = readUpdateId(update);

    if (updateId === null || !(await this.claimUpdate(updateId))) {
      return null;
    }

    try {
      const parsed = parseUpdate(update);
      const user = await this.users.upsertTelegramUser(parsed.profile);
      const response = await this.createResponse(parsed, user);

      await this.markProcessed(updateId);
      return response;
    } catch (error) {
      if (error instanceof InvalidTelegramUpdateError) {
        await this.markProcessed(updateId);
        return null;
      }

      await this.markFailed(updateId, 'BOT_PROCESSING_FAILED');
      this.logger.warn(
        { updateId: updateId.toString(), errorCode: 'BOT_PROCESSING_FAILED' },
        'Telegram update processing failed',
      );
      throw error;
    }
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

    switch (update.action.command) {
      case '/start':
        return {
          chatId: update.chatId,
          text: BOT_MESSAGES.START,
          keyboard: createMainMenu(user.role),
        };
      case '/help':
        return this.reply(update, BOT_MESSAGES.HELP);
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

    switch (callback) {
      case BOT_CALLBACKS.SERVICES:
        return this.reply(update, BOT_MESSAGES.SERVICES);
      case BOT_CALLBACKS.PRICING:
        return this.reply(update, BOT_MESSAGES.PRICING);
      case BOT_CALLBACKS.NEW_ORDER:
        return this.startOrder(update, user);
      case BOT_CALLBACKS.ORDER_URGENCY_STANDARD:
        return this.chooseUrgency(update, user, OrderUrgency.STANDARD);
      case BOT_CALLBACKS.ORDER_URGENCY_EXPRESS:
        return this.chooseUrgency(update, user, OrderUrgency.EXPRESS);
      case BOT_CALLBACKS.ORDER_MEDIA_SHEETS:
        return this.chooseMedia(update, user, OrderMediaType.SEPARATE_SHEETS);
      case BOT_CALLBACKS.ORDER_MEDIA_NOTEBOOK:
        return this.chooseMedia(update, user, OrderMediaType.CLIENT_NOTEBOOK);
      case BOT_CALLBACKS.ORDER_STATUS:
        return this.showOrderStatus(update, user);
      case BOT_CALLBACKS.ORDER_A3_ACCEPT:
        return this.acceptA3(update, user);
      case BOT_CALLBACKS.ORDER_CANCEL_CONFIRM:
        return this.confirmCancel(update, user);
      case BOT_CALLBACKS.ORDER_CANCEL_KEEP:
        await this.restoreSessionAfterCancel(user.id);
        return this.reply(update, BOT_MESSAGES.CANCEL);
      case BOT_CALLBACKS.HELP:
        return this.reply(update, BOT_MESSAGES.HELP);
      case BOT_CALLBACKS.ADMIN_OPEN:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }

        return {
          chatId: update.chatId,
          text: BOT_MESSAGES.ADMIN,
          keyboard: createAdminMenu(),
        };
      case BOT_CALLBACKS.ADMIN_BACK:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }

        return {
          chatId: update.chatId,
          text: BOT_MESSAGES.START,
          keyboard: createMainMenu(UserRole.ADMIN),
        };
      case BOT_CALLBACKS.ADMIN_PRICING:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.reply(
          update,
          [
            'Управление прайсом:',
            '/pricing_draft',
            '/pricing_set_tariff <draftId> <tariffVersionId> <KGS>',
            '/pricing_set_validity <draftId> <minutes>',
            '/pricing_set_rounding <draftId> <HALF_UP|UP> <0|2>',
            '/pricing_preview <draftId>',
            '/pricing_publish <draftId> <checksum>',
            '/catalog_tariff_create <code> <KGS> <ISO-date> <name_with_underscores>',
            '/catalog_tariff_active <id> <on|off>',
            '/catalog_tool_create <code> <PEN|PENCIL> <color> <name_with_underscores>',
            '/catalog_tool_active <id> <on|off>',
            '/catalog_media_create <code> <true|false> <name_with_underscores>',
            '/catalog_media_active <id> <on|off>',
            '/catalog_handwriting_create <formatVersion> <name_with_underscores>',
            '/catalog_handwriting_status <id> <DRAFT|ACTIVE|INACTIVE>',
          ].join('\n'),
        );
      case BOT_CALLBACKS.ADMIN_COMPILER:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.reply(
          update,
          [
            'Compiler prototype:',
            '/compiler_install_asset <handwritingProfileId>',
            '/compile <orderId>',
            '/compilation_status <compilationId>',
            '/compilation_preview <compilationId> <pageNumber>',
            'Base compilation создаёт JSON/SVG; production NC генерируется отдельно и только с VERIFIED profile.',
          ].join('\n'),
        );
      case BOT_CALLBACKS.ADMIN_PRODUCTION:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.reply(
          update,
          [
            'Производство:',
            '/production_queue',
            '/production_generate <jobId> <compilationId> <profileId>',
            '/production_rank <jobId> <version> <rank|clear> <reason>',
            '/production_start <jobId> CONFIRM',
            '/production_operation_start <operationId>',
            '/production_operation_complete <operationId>',
            '/production_operation_fail <operationId> <PAPER_DAMAGED|TOOL_FAILURE|PLOTTER_ALARM_REPORTED_MANUALLY|OTHER> <note>',
            '/production_finish <runId> CONFIRM',
            '/production_abort <runId> CONFIRM <reason>',
            '/production_download <artifactId>',
            '/production_reprint <sourceJobId> <page|full> <pageNumber|0> CONFIRM <reason>',
            '',
            'Все start/finish/abort/reprint требуют явного CONFIRM.',
          ].join('\n'),
        );
      case BOT_CALLBACKS.ADMIN_ARCHIVE:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.reply(
          update,
          [
            'Архивы:',
            '/archive_list',
            '/archive_download <archiveId>',
            '/archive_confirm <downloadId> CONFIRM',
            '/archive_regenerate <orderId> CONFIRM <reason>',
            '',
            'Confirmation запускает неизменяемый 48-часовой срок удаления.',
          ].join('\n'),
        );
      case BOT_CALLBACKS.ADMIN_DELIVERY:
        if (!(await this.adminGuard.canActivate(user.telegramId))) {
          return this.acknowledge(update, BOT_MESSAGES.ADMIN_DENIED);
        }
        return this.reply(
          update,
          [
            'Выдача:',
            '/delivery_list',
            '/delivery_propose <deliveryId> <version> <startsISO> <endsISO> <expiresISO|default> <location>',
            '/delivery_handover <deliveryId> <version> CONFIRM',
            '/notebook_intake <deliveryId> <version> CONFIRM <description>',
            '',
            'Клиент: /delivery_accept, /delivery_decline, /delivery_confirm.',
          ].join('\n'),
        );
      default:
        return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    }
  }

  private async showProductionQueue(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (
      !(await this.adminGuard.canActivate(user.telegramId)) ||
      this.productionQueue === undefined
    ) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const jobs = await this.productionQueue.list();
    if (jobs.length === 0) {
      return this.reply(update, 'Очередь производства пуста.');
    }
    const lines = jobs.slice(0, 20).map((job) => {
      const deadline =
        job.requestedDeadline?.toISOString().replace('T', ' ').slice(0, 16) ??
        'без срока';
      const slack =
        job.slackSeconds === null
          ? 'n/a'
          : `${Math.floor(job.slackSeconds / 60)} мин`;
      return `${job.position}. ${job.orderPublicId} · ${job.status} · ${job.serviceClass} · срок ${deadline} · slack ${slack}`;
    });
    return this.reply(
      update,
      [
        'Очередь производства:',
        ...lines,
        '',
        'NC доступен только после VERIFIED hardware profile и server-side validation.',
      ].join('\n'),
    );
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
      document: {
        body: artifact.body,
        filename: `production-${artifactId}.${artifact.mediaType === 'application/x-gcode' ? 'nc' : 'json'}`,
      },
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
    if (archives.length === 0) return this.reply(update, 'Архивов нет.');
    return this.reply(
      update,
      archives
        .map(
          (archive) =>
            `${archive.id} | order ${archive.order.publicId} | v${archive.version} | ${archive.status} | ${archive.sizeBytes?.toString() ?? '-'} bytes | delete ${archive.deleteAfter?.toISOString() ?? '-'}`,
        )
        .join('\n'),
    );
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
    if (deliveries.length === 0) return this.reply(update, 'Выдач нет.');
    return this.reply(
      update,
      deliveries
        .map(
          (delivery) =>
            `${delivery.id} | order ${delivery.order.publicId} | ${delivery.type} | ${delivery.status} | v${delivery.version} | ${delivery.completionPolicy}`,
        )
        .join('\n'),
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
    if (this.orders === undefined)
      return this.reply(update, BOT_MESSAGES.NEW_ORDER);
    const order = await this.orders.createOrGetDraft(
      user,
      `tg:${update.updateId.toString()}:order-create`,
    );
    const summary = await this.orders.getSummary(user, order.id);
    if (summary.requestedDeadline === null) {
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_DEADLINE,
        order.id,
      );
      return this.reply(update, BOT_MESSAGES.NEW_ORDER);
    }
    if (summary.urgency === null) {
      await this.setSession(
        user.id,
        BotSessionState.AWAITING_URGENCY,
        order.id,
      );
      return this.urgencyResponse(update);
    }
    if (summary.mediaType === null) {
      await this.setSession(user.id, BotSessionState.AWAITING_MEDIA, order.id);
      return this.mediaResponse(update);
    }
    await this.setSession(user.id, BotSessionState.AWAITING_DOCUMENT, order.id);
    return this.showOrderStatus(update, user);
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
    if (!(await this.isPricingAdmin(user)) || this.catalogAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [code, rawType, color, rawName] = this.commandArgs(update);
    const type = Object.values(ToolType).find((item) => item === rawType);
    if (
      code === undefined ||
      type === undefined ||
      color === undefined ||
      rawName === undefined
    ) {
      return this.reply(
        update,
        'Формат: /catalog_tool_create <code> <PEN|PENCIL> <color> <name_with_underscores>',
      );
    }
    const tool = await this.catalogAdmin.createTool(user, {
      code,
      type,
      color,
      displayName: rawName.replaceAll('_', ' '),
    });
    return this.reply(
      update,
      `Tool создан: ${tool.id}. По умолчанию неактивен.`,
    );
  }

  private async createCatalogMedia(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (!(await this.isPricingAdmin(user)) || this.catalogAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [code, rawRequiresMeeting, rawName] = this.commandArgs(update);
    if (
      code === undefined ||
      (rawRequiresMeeting !== 'true' && rawRequiresMeeting !== 'false') ||
      rawName === undefined
    ) {
      return this.reply(
        update,
        'Формат: /catalog_media_create <code> <true|false> <name_with_underscores>',
      );
    }
    const media = await this.catalogAdmin.createMediaType(user, {
      code,
      displayName: rawName.replaceAll('_', ' '),
      requiresMeeting: rawRequiresMeeting === 'true',
    });
    return this.reply(
      update,
      `MediaType создан: ${media.id}. По умолчанию неактивен.`,
    );
  }

  private async createCatalogHandwriting(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (!(await this.isPricingAdmin(user)) || this.catalogAdmin === undefined) {
      return this.reply(update, BOT_MESSAGES.ADMIN_DENIED);
    }
    const [rawFormatVersion, rawName] = this.commandArgs(update);
    const formatVersion = Number(rawFormatVersion);
    if (!Number.isSafeInteger(formatVersion) || rawName === undefined) {
      return this.reply(
        update,
        'Формат: /catalog_handwriting_create <formatVersion> <name_with_underscores>',
      );
    }
    const profile = await this.catalogAdmin.createPresetHandwriting(
      user,
      rawName.replaceAll('_', ' '),
      formatVersion,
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
    );
    return {
      chatId: update.chatId,
      text: BOT_MESSAGES.ORDER_URGENCY,
      keyboard: {
        inline_keyboard: [
          [
            {
              text: 'Обычная',
              callback_data: BOT_CALLBACKS.ORDER_URGENCY_STANDARD,
            },
            {
              text: 'Срочная',
              callback_data: BOT_CALLBACKS.ORDER_URGENCY_EXPRESS,
            },
          ],
        ],
      },
    };
  }

  private async chooseUrgency(
    update: ParsedBotUpdate,
    user: User,
    urgency: OrderUrgency,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_URGENCY ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    }
    await this.orders.configure(
      user,
      session.orderId,
      { urgency },
      `tg:${update.updateId.toString()}:urgency`,
    );
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_MEDIA,
      session.orderId,
    );
    return {
      chatId: update.chatId,
      callbackAnswer: '',
      text: BOT_MESSAGES.ORDER_MEDIA,
      keyboard: {
        inline_keyboard: [
          [
            {
              text: 'Отдельные листы',
              callback_data: BOT_CALLBACKS.ORDER_MEDIA_SHEETS,
            },
            {
              text: 'Тетрадь клиента',
              callback_data: BOT_CALLBACKS.ORDER_MEDIA_NOTEBOOK,
            },
          ],
        ],
      },
    };
  }

  private async chooseMedia(
    update: ParsedBotUpdate,
    user: User,
    mediaType: OrderMediaType,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
    if (
      session?.state !== BotSessionState.AWAITING_MEDIA ||
      session.orderId === null ||
      this.orders === undefined
    ) {
      return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    }
    await this.orders.configure(
      user,
      session.orderId,
      { mediaType },
      `tg:${update.updateId.toString()}:media`,
    );
    await this.setSession(
      user.id,
      BotSessionState.AWAITING_DOCUMENT,
      session.orderId,
    );
    return this.reply(update, BOT_MESSAGES.ORDER_DOCUMENT);
  }

  private async handleDocument(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    const session = await this.getSession(user.id);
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
      );
    }
    return {
      chatId: update.chatId,
      text: BOT_MESSAGES.ORDER_ANALYZING,
      keyboard: {
        inline_keyboard: [
          [
            {
              text: 'Проверить результат',
              callback_data: BOT_CALLBACKS.ORDER_STATUS,
            },
          ],
        ],
      },
    };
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
    const summary = await this.orders.getSummary(user, orderId);
    if (
      summary.analysisStatus === 'PENDING' ||
      summary.analysisStatus === 'PROCESSING'
    ) {
      return this.reply(update, BOT_MESSAGES.ORDER_ANALYZING);
    }
    if (summary.analysisStatus === 'FAILED') {
      return this.reply(
        update,
        'Документ не удалось достоверно проанализировать. Замените DOCX.',
      );
    }
    if (summary.analysisStatus === 'COMPLETED') {
      const text = `Заказ ${summary.publicId}: ${summary.pageCount ?? 0} стр., файл ${summary.fileName ?? 'DOCX'}. Цена ещё не рассчитана.`;
      if (summary.hasA3 && !summary.a3Accepted) {
        await this.setSession(
          user.id,
          BotSessionState.AWAITING_A3_CONFIRMATION,
          orderId,
        );
        return {
          chatId: update.chatId,
          callbackAnswer: update.action.kind === 'callback' ? '' : undefined,
          text: `${text}\n${BOT_MESSAGES.ORDER_A3_WARNING}`,
          keyboard: {
            inline_keyboard: [
              [
                {
                  text: 'Принимаю риск A3',
                  callback_data: BOT_CALLBACKS.ORDER_A3_ACCEPT,
                },
              ],
            ],
          },
        };
      }
      return this.reply(update, text);
    }
    return this.reply(update, BOT_MESSAGES.ORDER_DOCUMENT);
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
      BotSessionState.AWAITING_DOCUMENT,
      session.orderId,
    );
    return this.showOrderStatus(update, user);
  }

  private async handleCancel(
    update: ParsedBotUpdate,
    user: User,
  ): Promise<BotResponse> {
    if (this.orders === undefined)
      return this.reply(update, BOT_MESSAGES.CANCEL);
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
      );
      return {
        chatId: update.chatId,
        text: BOT_MESSAGES.ORDER_CANCEL_CONFIRM,
        keyboard: {
          inline_keyboard: [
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
          ],
        },
      };
    }
    await this.orders?.cancel(
      user,
      order.id,
      `tg:${update.updateId.toString()}:cancel`,
    );
    await this.clearSession(user.id);
    return this.reply(update, BOT_MESSAGES.ORDER_CANCELLED);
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
    return this.reply(update, BOT_MESSAGES.ORDER_CANCELLED);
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

  private getSession(userId: string) {
    return this.prisma.botSession.findFirst({
      where: { userId, expiresAt: { gt: new Date() } },
    });
  }

  private async setSession(
    userId: string,
    state: BotSessionState,
    orderId: string,
    returnState?: BotSessionState,
  ): Promise<void> {
    await this.prisma.botSession.upsert({
      where: { userId },
      create: {
        userId,
        state,
        orderId,
        returnState: returnState ?? null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
      update: {
        state,
        orderId,
        returnState: returnState ?? null,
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
    );
  }

  private reply(update: ParsedBotUpdate, text: string): BotResponse {
    return {
      chatId: update.chatId,
      text,
      ...(update.action.kind === 'callback' ? { callbackAnswer: '' } : {}),
    };
  }

  private urgencyResponse(update: ParsedBotUpdate): BotResponse {
    return {
      chatId: update.chatId,
      text: BOT_MESSAGES.ORDER_URGENCY,
      ...(update.action.kind === 'callback' ? { callbackAnswer: '' } : {}),
      keyboard: {
        inline_keyboard: [
          [
            {
              text: 'Обычная',
              callback_data: BOT_CALLBACKS.ORDER_URGENCY_STANDARD,
            },
            {
              text: 'Срочная',
              callback_data: BOT_CALLBACKS.ORDER_URGENCY_EXPRESS,
            },
          ],
        ],
      },
    };
  }

  private mediaResponse(update: ParsedBotUpdate): BotResponse {
    return {
      chatId: update.chatId,
      text: BOT_MESSAGES.ORDER_MEDIA,
      ...(update.action.kind === 'callback' ? { callbackAnswer: '' } : {}),
      keyboard: {
        inline_keyboard: [
          [
            {
              text: 'Отдельные листы',
              callback_data: BOT_CALLBACKS.ORDER_MEDIA_SHEETS,
            },
            {
              text: 'Тетрадь клиента',
              callback_data: BOT_CALLBACKS.ORDER_MEDIA_NOTEBOOK,
            },
          ],
        ],
      },
    };
  }

  private acknowledge(update: ParsedBotUpdate, text: string): BotResponse {
    return { chatId: update.chatId, callbackAnswer: text };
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
