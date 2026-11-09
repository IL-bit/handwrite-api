import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { Telegraf } from 'telegraf';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { BOT_MESSAGES } from './bot.constants.js';
import { BotService, type BotResponse } from './bot.service.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getCallbackId(update: unknown): string | null {
  if (!isRecord(update) || !isRecord(update.callback_query)) {
    return null;
  }

  return typeof update.callback_query.id === 'string'
    ? update.callback_query.id
    : null;
}

function getFallbackChatId(update: unknown): string | null {
  if (!isRecord(update)) {
    return null;
  }

  const source = isRecord(update.message)
    ? update.message
    : isRecord(update.callback_query) && isRecord(update.callback_query.from)
      ? { chat: update.callback_query.from }
      : null;

  if (!isRecord(source) || !isRecord(source.chat)) {
    return null;
  }

  const chatId = source.chat.id;
  return typeof chatId === 'number' && Number.isSafeInteger(chatId)
    ? String(chatId)
    : null;
}

function getSafeUpdateMetadata(update: unknown): {
  updateId?: string;
  updateType: string;
} {
  if (!isRecord(update)) {
    return { updateType: 'invalid' };
  }

  const updateId =
    typeof update.update_id === 'number' &&
    Number.isSafeInteger(update.update_id)
      ? String(update.update_id)
      : undefined;
  const updateType = isRecord(update.callback_query)
    ? 'callback_query'
    : isRecord(update.message)
      ? 'message'
      : 'unsupported';

  return { updateId, updateType };
}

@Injectable()
export class TelegramTransport
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly enabled: boolean;
  private readonly transport: 'polling' | 'webhook';
  private readonly bot?: Telegraf;
  private pollingStarted = false;

  constructor(
    config: ConfigService<EnvironmentVariables, true>,
    private readonly botService: BotService,
    @InjectPinoLogger(TelegramTransport.name)
    private readonly logger: PinoLogger,
  ) {
    this.enabled = config.get('TELEGRAM_ENABLED', { infer: true });
    this.transport = config.get('TELEGRAM_TRANSPORT', { infer: true });
    const token = config.get('TELEGRAM_BOT_TOKEN', { infer: true });

    if (this.enabled && token !== undefined) {
      this.bot = new Telegraf(token);
      this.bot.use(async (context) => {
        await this.deliver(context.update);
      });
      this.bot.catch((error, context) => {
        this.logger.warn(
          {
            ...getSafeUpdateMetadata(context.update),
            errorCode: 'TELEGRAM_MIDDLEWARE_FAILED',
          },
          'Telegram middleware failed',
        );
      });
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    if (
      !this.enabled ||
      this.transport !== 'polling' ||
      this.bot === undefined
    ) {
      return;
    }

    await this.bot.launch({
      allowedUpdates: ['message', 'callback_query'],
      dropPendingUpdates: false,
    });
    this.pollingStarted = true;
    this.logger.info({ transport: 'polling' }, 'Telegram transport started');
  }

  onApplicationShutdown(signal?: string): void {
    if (!this.pollingStarted || this.bot === undefined) {
      return;
    }

    this.bot.stop(signal ?? 'application shutdown');
    this.pollingStarted = false;
  }

  isWebhookEnabled(): boolean {
    return (
      this.enabled && this.transport === 'webhook' && this.bot !== undefined
    );
  }

  async handleWebhookUpdate(update: unknown): Promise<void> {
    if (!this.isWebhookEnabled()) {
      return;
    }

    await this.deliver(update);
  }

  private async deliver(update: unknown): Promise<void> {
    if (this.bot === undefined) {
      return;
    }

    let response: BotResponse | null = null;

    try {
      response = await this.botService.process(update);
    } catch {
      await this.sendFailureResponse(update);
      return;
    }

    try {
      const callbackId = getCallbackId(update);

      if (callbackId !== null) {
        await this.bot.telegram.answerCbQuery(
          callbackId,
          response?.callbackAnswer || undefined,
        );
      }

      if (response?.text !== undefined) {
        await this.bot.telegram.sendMessage(response.chatId, response.text, {
          ...(response.keyboard === undefined
            ? {}
            : { reply_markup: response.keyboard }),
        });
      }
    } catch {
      this.logger.warn(
        {
          ...getSafeUpdateMetadata(update),
          errorCode: 'TELEGRAM_SEND_FAILED',
        },
        'Telegram response delivery failed',
      );
    }
  }

  private async sendFailureResponse(update: unknown): Promise<void> {
    if (this.bot === undefined) {
      return;
    }

    try {
      const callbackId = getCallbackId(update);

      if (callbackId !== null) {
        await this.bot.telegram.answerCbQuery(
          callbackId,
          BOT_MESSAGES.TEMPORARY_ERROR,
        );
        return;
      }

      const chatId = getFallbackChatId(update);

      if (chatId !== null) {
        await this.bot.telegram.sendMessage(
          chatId,
          BOT_MESSAGES.TEMPORARY_ERROR,
        );
      }
    } catch {
      this.logger.warn(
        {
          ...getSafeUpdateMetadata(update),
          errorCode: 'TELEGRAM_ERROR_RESPONSE_FAILED',
        },
        'Telegram error response delivery failed',
      );
    }
  }
}
