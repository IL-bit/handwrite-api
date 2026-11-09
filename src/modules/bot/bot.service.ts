import { Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { User } from '../../generated/prisma/client.js';
import {
  TelegramUpdateStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import type { TelegramProfileInput } from '../users/users.types.js';
import { BOT_CALLBACKS, BOT_MESSAGES } from './bot.constants.js';
import { TelegramAdminGuard } from './guards/telegram-admin.guard.js';
import { createAdminMenu } from './keyboards/admin-menu.keyboard.js';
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
  { kind: 'command'; command: string } | { kind: 'callback'; data: string };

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

    return {
      updateId,
      chatId: String(chatId),
      profile: parseProfile(message.from),
      action: { kind: 'command', command: normalizeCommand(text) },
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
  ) {}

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
        return this.reply(update, BOT_MESSAGES.CANCEL);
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
        return this.reply(update, BOT_MESSAGES.NEW_ORDER);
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
      default:
        return this.acknowledge(update, BOT_MESSAGES.UNKNOWN);
    }
  }

  private reply(update: ParsedBotUpdate, text: string): BotResponse {
    return {
      chatId: update.chatId,
      text,
      ...(update.action.kind === 'callback' ? { callbackAnswer: '' } : {}),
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
