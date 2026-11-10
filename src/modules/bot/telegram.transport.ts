import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { Input, Telegraf } from 'telegraf';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { TelegramNotificationStatus } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { BOT_MESSAGES } from './bot.constants.js';
import { formatDeliveryInterval } from '../delivery/delivery-time.js';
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
  private notificationTimer?: NodeJS.Timeout;

  constructor(
    config: ConfigService<EnvironmentVariables, true>,
    private readonly botService: BotService,
    @InjectPinoLogger(TelegramTransport.name)
    private readonly logger: PinoLogger,
    @Optional() private readonly prisma?: PrismaService,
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
    if (!this.enabled || this.bot === undefined) return;
    if (this.transport === 'polling') {
      await this.bot.launch({
        allowedUpdates: ['message', 'callback_query'],
        dropPendingUpdates: false,
      });
      this.pollingStarted = true;
      this.logger.info({ transport: 'polling' }, 'Telegram transport started');
    }
    this.notificationTimer = setInterval(
      () => void this.runNotificationDelivery(),
      2_000,
    );
    this.notificationTimer.unref();
    void this.runNotificationDelivery();
  }

  onApplicationShutdown(signal?: string): void {
    if (this.notificationTimer !== undefined) {
      clearInterval(this.notificationTimer);
    }
    if (this.pollingStarted && this.bot !== undefined) {
      this.bot.stop(signal ?? 'application shutdown');
      this.pollingStarted = false;
    }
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
      if (response?.document !== undefined) {
        await this.bot.telegram.sendDocument(
          response.chatId,
          Buffer.isBuffer(response.document.body)
            ? Input.fromBuffer(
                response.document.body,
                response.document.filename,
              )
            : Input.fromReadableStream(
                response.document.body,
                response.document.filename,
              ),
        );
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

  private async deliverPendingNotification(): Promise<void> {
    if (this.bot === undefined || this.prisma === undefined) return;
    const staleBefore = new Date(Date.now() - 5 * 60 * 1_000);
    const notification = await this.prisma.telegramNotification.findFirst({
      where: {
        attempts: { lt: 5 },
        availableAt: { lte: new Date() },
        OR: [
          { status: TelegramNotificationStatus.PENDING },
          {
            status: TelegramNotificationStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { telegramId: true } } },
    });
    if (notification === null) return;
    const claimed = await this.prisma.telegramNotification.updateMany({
      where: {
        id: notification.id,
        attempts: notification.attempts,
        OR: [
          { status: TelegramNotificationStatus.PENDING },
          {
            status: TelegramNotificationStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      data: {
        status: TelegramNotificationStatus.PROCESSING,
        attempts: { increment: 1 },
        lockedAt: new Date(),
        lastErrorCode: null,
      },
    });
    if (claimed.count !== 1) return;
    try {
      const text =
        notification.type === 'DOCUMENT_ANALYSIS_COMPLETED'
          ? 'Анализ DOCX завершён. Откройте заказ, чтобы посмотреть сводку.'
          : 'DOCX не удалось достоверно проанализировать. Откройте заказ и замените файл.';
      await this.bot.telegram.sendMessage(
        notification.user.telegramId.toString(),
        text,
      );
      await this.prisma.telegramNotification.update({
        where: { id: notification.id },
        data: {
          status: TelegramNotificationStatus.SENT,
          lockedAt: null,
        },
      });
    } catch {
      const exhausted = notification.attempts + 1 >= 5;
      await this.prisma.telegramNotification.update({
        where: { id: notification.id },
        data: {
          status: exhausted
            ? TelegramNotificationStatus.FAILED
            : TelegramNotificationStatus.PENDING,
          lockedAt: null,
          lastErrorCode: 'TELEGRAM_NOTIFICATION_SEND_FAILED',
          availableAt: new Date(Date.now() + 30_000),
        },
      });
    }
  }

  private async runNotificationDelivery(): Promise<void> {
    try {
      await this.deliverPendingNotification();
      await this.deliverPendingDeliveryNotification();
    } catch {
      this.logger.warn(
        { errorCode: 'TELEGRAM_NOTIFICATION_WORKER_FAILED' },
        'Telegram notification worker failed',
      );
    }
  }

  private async deliverPendingDeliveryNotification(): Promise<void> {
    if (this.bot === undefined || this.prisma === undefined) return;
    const message = await this.prisma.outboxMessage.findFirst({
      where: {
        eventType: 'delivery.notification-requested.v1',
        processedAt: null,
        attempts: { lt: 5 },
        availableAt: { lte: new Date() },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (message === null) return;
    const claimed = await this.prisma.outboxMessage.updateMany({
      where: {
        id: message.id,
        processedAt: null,
        attempts: message.attempts,
        availableAt: { lte: new Date() },
      },
      data: {
        attempts: { increment: 1 },
        availableAt: new Date(Date.now() + 5 * 60_000),
        lastErrorCode: null,
      },
    });
    if (claimed.count !== 1) return;
    try {
      const payload = message.payload;
      if (!isRecord(payload) || typeof payload.deliveryId !== 'string') {
        throw new Error('INVALID_DELIVERY_NOTIFICATION');
      }
      const delivery = await this.prisma.delivery.findUnique({
        where: { id: payload.deliveryId },
        include: {
          order: { include: { user: { select: { telegramId: true } } } },
          acceptedProposal: true,
        },
      });
      if (delivery === null) throw new Error('DELIVERY_NOT_FOUND');
      const proposal =
        typeof payload.proposalId === 'string'
          ? await this.prisma.deliveryProposal.findUnique({
              where: { id: payload.proposalId },
            })
          : null;
      const type = typeof payload.type === 'string' ? payload.type : '';
      let text: string | null = null;
      if (type === 'SEND_PROPOSAL' && proposal?.status === 'PROPOSED') {
        text = [
          'Предложена встреча.',
          formatDeliveryInterval(proposal),
          `Место: ${proposal.location}`,
          `Принять: /delivery_accept ${proposal.id} ${proposal.version}`,
          `Отклонить: /delivery_decline ${proposal.id} ${proposal.version} <комментарий>`,
        ].join('\n');
      } else if (
        type === 'SEND_REMINDER' &&
        proposal?.status === 'ACCEPTED' &&
        delivery.status === 'SCHEDULED'
      ) {
        text = [
          'Напоминание о согласованной встрече.',
          formatDeliveryInterval(proposal),
          `Место: ${proposal.location}`,
        ].join('\n');
      } else if (
        type === 'SEND_HANDOVER_CONFIRMATION_REQUEST' &&
        delivery.status === 'HANDED_OVER'
      ) {
        text = `Администратор подтвердил передачу. Подтвердите получение: /delivery_confirm ${delivery.id}`;
      }
      if (text !== null) {
        await this.bot.telegram.sendMessage(
          delivery.order.user.telegramId.toString(),
          text,
        );
      }
      await this.prisma.outboxMessage.update({
        where: { id: message.id },
        data: { processedAt: new Date(), lastErrorCode: null },
      });
    } catch {
      const exhausted = message.attempts + 1 >= 5;
      await this.prisma.outboxMessage.update({
        where: { id: message.id },
        data: {
          availableAt: new Date(Date.now() + 30_000),
          lastErrorCode: exhausted
            ? 'DELIVERY_NOTIFICATION_EXHAUSTED'
            : 'DELIVERY_NOTIFICATION_SEND_FAILED',
        },
      });
    }
  }
}
