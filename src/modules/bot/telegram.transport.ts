import { describeAnalysisFailure } from '../document-processing/analysis-failure.js';
import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { Input, Telegraf, TelegramError } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import type { EnvironmentVariables } from '../../config/app.config.js';
import {
  PaymentAttemptStatus,
  PaymentJobStatus,
  PaymentJobType,
  PaymentRejectionReason,
  TelegramNotificationStatus,
} from '../../generated/prisma/enums.js';
import { bishkekDateKey } from '../payments/settings/bishkek-time.js';
import { formatRate } from './payment-settings.view.js';
import { PrismaService } from '../../database/prisma.service.js';
import { BOT_MESSAGES } from './bot.constants.js';
import { formatDeliveryInterval } from '../delivery/delivery-time.js';
import { BotService, type BotResponse } from './bot.service.js';
import { escapeHtml, formatBishkekDate, formatKgs } from './telegram-ui.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function handwritingProblemLabel(code: string): string {
  const labels: Record<string, string> = {
    EMPTY_CELL: 'ячейка пустая или штрих слишком светлый',
    GLYPH_TOO_SMALL: 'символ написан слишком мелко',
    GLYPH_TOUCHES_BORDER: 'символ касается границы ячейки',
    VECTORIZATION_FAILED: 'не удалось выделить непрерывные штрихи',
    MARKERS_NOT_FOUND: 'не видны четыре контрольные метки',
    CELL_OUTSIDE_PAGE: 'страница обрезана или сильно искажена',
    TEMPLATE_REFERENCE_MISMATCH:
      'это шаблон другого шрифта — нужен PDF, скачанный для этого шрифта',
    TEMPLATE_QR_UNREADABLE:
      'не читается QR-код в правом верхнем углу — пересними страницу целиком',
    TEMPLATE_VERSION_MISMATCH:
      'страница из старого шаблона — заполни новый шаблон этого шрифта',
    TEMPLATE_PAGE_ORDER: 'страница стоит не на своём месте',
    CONTROL_TEXT_EMPTY: 'не заполнено контрольное предложение',
    TOO_MANY_OBJECTS: 'в ячейке слишком много посторонних штрихов',
    PAGE_COUNT_MISMATCH:
      'в PDF не все страницы шаблона (в новом — 11) или есть лишние',
    CURSIVE_ANCHOR_MISSING:
      'у буквы прописи нет соединения: начни у левой точки на линии и закончи у правой, если они есть в клетке',
    CURSIVE_TOO_WIDE:
      'в клетке прописи нужна одна буква, а не цепочка из нескольких',
    TOO_MANY_EMPTY_CELLS: 'больше 10% клеток пустые — заполни все символы',
    INVALID_PDF: 'PDF не открывается',
    INVALID_PDF_SIZE: 'размер PDF вне допустимого диапазона',
  };
  return labels[code] ?? 'символ не прошёл проверку качества';
}

function isMessageNotModified(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const response = isRecord(error.response) ? error.response : null;
  const description =
    typeof error.description === 'string'
      ? error.description
      : typeof response?.description === 'string'
        ? response.description
        : '';
  return description.toLowerCase().includes('message is not modified');
}

function getCallbackId(update: unknown): string | null {
  if (!isRecord(update) || !isRecord(update.callback_query)) {
    return null;
  }

  return typeof update.callback_query.id === 'string'
    ? update.callback_query.id
    : null;
}

function getActorTelegramId(update: unknown): bigint | null {
  if (!isRecord(update)) return null;
  const from = isRecord(update.message)
    ? update.message.from
    : isRecord(update.callback_query)
      ? update.callback_query.from
      : null;
  if (
    !isRecord(from) ||
    typeof from.id !== 'number' ||
    !Number.isSafeInteger(from.id)
  ) {
    return null;
  }
  return BigInt(from.id);
}

function getSourceMessageId(update: unknown): number | null {
  if (!isRecord(update)) return null;
  const source = isRecord(update.callback_query)
    ? update.callback_query.message
    : update.message;
  if (!isRecord(source)) return null;
  return typeof source.message_id === 'number' &&
    Number.isSafeInteger(source.message_id)
    ? source.message_id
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

/**
 * Customer text for a confirmed payment. It must not promise production
 * while the order is still partly unpaid: the payment notification is sent
 * independently of the production job, which is created asynchronously.
 */
export function paymentConfirmedText(order: {
  status: string;
  paymentHold: boolean;
  productionHoldReason: string | null;
}): string {
  if (order.status === 'AWAITING_PAYMENT' || order.paymentHold) {
    return '✅ Платёж подтверждён. Заказ будет передан в производство после полной оплаты.';
  }
  if (
    order.status === 'WAITING_FOR_HANDWRITING' ||
    order.productionHoldReason === 'HANDWRITING_NOT_READY'
  ) {
    return '✅ Оплата подтверждена. Заказ сохранён и ожидает проверки вашего шрифта; производство пока не начнётся.';
  }
  return '✅ Оплата подтверждена. Заказ принят и готовится к производству.';
}

@Injectable()
export class TelegramTransport
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly enabled: boolean;
  private readonly transport: 'polling' | 'webhook';
  private readonly webhookUrl?: string;
  private readonly webhookSecret?: string;
  private readonly bot?: Telegraf;
  private pollingStarted = false;
  private notificationTimer?: NodeJS.Timeout;
  private readonly adminTelegramId?: string;

  constructor(
    config: ConfigService<EnvironmentVariables, true>,
    private readonly botService: BotService,
    @InjectPinoLogger(TelegramTransport.name)
    private readonly logger: PinoLogger,
    @Optional() private readonly prisma?: PrismaService,
  ) {
    this.enabled = config.get('TELEGRAM_ENABLED', { infer: true });
    this.transport = config.get('TELEGRAM_TRANSPORT', { infer: true });
    this.webhookUrl = config.get('TELEGRAM_WEBHOOK_URL', { infer: true });
    this.webhookSecret = config.get('TELEGRAM_WEBHOOK_SECRET', { infer: true });
    const token = config.get('TELEGRAM_BOT_TOKEN', { infer: true });
    this.adminTelegramId = config.get('TELEGRAM_ADMIN_ID', { infer: true });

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
    } else {
      // Not awaited: a slow Telegram API must not hold back the HTTP server.
      void this.registerWebhook();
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

  private async registerWebhook(): Promise<void> {
    if (
      this.bot === undefined ||
      this.webhookUrl === undefined ||
      this.webhookSecret === undefined
    ) {
      return;
    }
    try {
      await this.bot.telegram.setWebhook(this.webhookUrl, {
        secret_token: this.webhookSecret,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
      });
      this.logger.info({ transport: 'webhook' }, 'Telegram webhook registered');
    } catch (error) {
      // The error itself may carry the API URL with the bot token.
      this.logger.error(
        {
          errorCode: 'TELEGRAM_WEBHOOK_REGISTRATION_FAILED',
          ...(error instanceof TelegramError
            ? { telegramErrorCode: error.code }
            : {}),
        },
        'Telegram webhook registration failed',
      );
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
    const callbackId = getCallbackId(update);
    // Telegram accepts exactly one answer per callback query. Answering early
    // with an empty text used to swallow every later toast and the error
    // fallback, so the answer is sent once, after processing (D1).
    let callbackAnswered = false;
    const answerCallback = async (text?: string): Promise<void> => {
      if (callbackId === null || callbackAnswered || this.bot === undefined)
        return;
      callbackAnswered = true;
      await (
        text === undefined || text === ''
          ? this.bot.telegram.answerCbQuery(callbackId)
          : this.bot.telegram.answerCbQuery(callbackId, text)
      ).catch(() => undefined);
    };
    const telegramId = getActorTelegramId(update);
    const previousScreenMessageId =
      telegramId === null ||
      typeof this.botService.getActiveScreen !== 'function'
        ? null
        : await this.botService.getActiveScreen(telegramId).catch(() => null);

    try {
      response = await this.botService.process(update);
    } catch (error) {
      this.logger.warn(
        {
          ...getSafeUpdateMetadata(update),
          errorCode: 'TELEGRAM_PROCESS_FAILED',
          errorClass:
            error instanceof Error
              ? error.constructor.name || error.name
              : typeof error,
        },
        'Telegram update processing threw',
      );
      await answerCallback(BOT_MESSAGES.TEMPORARY_ERROR);
      await this.sendFailureResponse(update);
      return;
    }
    await answerCallback(response?.callbackAnswer);

    try {
      const responseSourceMessageId = getSourceMessageId(update);
      // A picture that comes with a new screen goes above it, so the buttons
      // stay at the bottom of the chat. The screen must appear regardless.
      const photoFirst =
        response?.photo !== undefined &&
        response.text !== undefined &&
        response.presentation === 'new-screen';
      if (photoFirst && response?.photo !== undefined) {
        try {
          await this.sendResponsePhoto(response.chatId, response.photo);
        } catch {
          this.logger.warn(
            {
              ...getSafeUpdateMetadata(update),
              errorCode: 'TELEGRAM_PHOTO_SEND_FAILED',
            },
            'Telegram photo delivery failed',
          );
        }
      }
      if (response?.text !== undefined) {
        const options = {
          ...(response.parseMode === undefined
            ? {}
            : { parse_mode: response.parseMode }),
          ...(response.keyboard === undefined
            ? {}
            : {
                reply_markup:
                  response.keyboard as unknown as InlineKeyboardMarkup,
              }),
        };
        let deliveredMessageId: number | null = null;
        const screenRevision =
          (response.presentation === 'screen' ||
            response.presentation === 'new-screen') &&
          telegramId !== null &&
          typeof this.botService.reserveScreen === 'function'
            ? await this.botService.reserveScreen(telegramId).catch(() => null)
            : null;
        const sourceMessageId = responseSourceMessageId;
        if (
          response.presentation === 'screen' &&
          callbackId !== null &&
          sourceMessageId !== null
        ) {
          try {
            await this.bot.telegram.editMessageText(
              response.chatId,
              sourceMessageId,
              undefined,
              response.text,
              options,
            );
            deliveredMessageId = sourceMessageId;
          } catch (error) {
            if (isMessageNotModified(error)) {
              deliveredMessageId = sourceMessageId;
            } else {
              await this.deactivateKeyboard(response.chatId, sourceMessageId);
            }
          }
        }
        if (deliveredMessageId === null) {
          const message = await this.bot.telegram.sendMessage(
            response.chatId,
            response.text,
            options,
          );
          deliveredMessageId = message.message_id;
        }
        if (
          (response.presentation === 'screen' ||
            response.presentation === 'new-screen') &&
          telegramId !== null &&
          deliveredMessageId !== null &&
          screenRevision !== null &&
          typeof this.botService.rememberReservedScreen === 'function'
        ) {
          const remembered = await this.botService
            .rememberReservedScreen(
              telegramId,
              deliveredMessageId,
              screenRevision,
            )
            .catch(() => false);
          if (!remembered) {
            await this.deactivateKeyboard(response.chatId, deliveredMessageId);
          } else if (
            previousScreenMessageId !== null &&
            previousScreenMessageId !== deliveredMessageId
          ) {
            await this.removeReplaceableScreen(
              response.chatId,
              previousScreenMessageId,
            );
          }
        }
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
      if (response?.photo !== undefined && !photoFirst) {
        await this.sendResponsePhoto(response.chatId, response.photo);
      }
      // A typed answer to a step (a date, a hash, a DOCX, a payment
      // screenshot) has done its job once the next screen replaced the
      // prompt: it is removed too, so the chat keeps only the current screen.
      // Files are referenced by file_id, which stays valid after deletion.
      const answeredWithScreen =
        response?.text !== undefined &&
        (response.presentation === 'screen' ||
          response.presentation === 'new-screen');
      if (
        response !== null &&
        (response.deleteSourceMessage === true || answeredWithScreen) &&
        responseSourceMessageId !== null &&
        callbackId === null
      ) {
        // Removing a message with payment details is best-effort.
        await this.bot.telegram
          .deleteMessage(response.chatId, responseSourceMessageId)
          .catch(() => undefined);
      }
      if (
        response?.deactivateSource === true &&
        responseSourceMessageId !== null
      ) {
        await this.deactivateKeyboard(response.chatId, responseSourceMessageId);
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

  private async sendResponsePhoto(
    chatId: string,
    photo: NonNullable<BotResponse['photo']>,
  ): Promise<void> {
    if (this.bot === undefined) return;
    await this.bot.telegram.sendPhoto(
      chatId,
      Buffer.isBuffer(photo.body)
        ? Input.fromBuffer(photo.body, photo.filename)
        : Input.fromReadableStream(photo.body, photo.filename),
      photo.caption === undefined ? undefined : { caption: photo.caption },
    );
  }

  private async deactivateKeyboard(
    chatId: string,
    messageId: number,
  ): Promise<void> {
    if (this.bot === undefined) return;
    try {
      await this.bot.telegram.editMessageReplyMarkup(
        chatId,
        messageId,
        undefined,
        { inline_keyboard: [] },
      );
    } catch {
      // Cleanup is best-effort and must not affect a completed business action.
    }
  }

  private async removeReplaceableScreen(
    chatId: string,
    messageId: number,
  ): Promise<void> {
    if (this.bot === undefined) return;
    try {
      await this.bot.telegram.deleteMessage(chatId, messageId);
    } catch {
      await this.deactivateKeyboard(chatId, messageId);
    }
  }

  private async sendFailureResponse(update: unknown): Promise<void> {
    if (this.bot === undefined) {
      return;
    }

    try {
      // The callback (if any) is already answered by deliver(); the failure
      // is always shown as a message so it cannot disappear silently.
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
      include: {
        user: { select: { telegramId: true } },
        documentAnalysis: {
          select: { orderId: true, failureCode: true, paperSizes: true },
        },
      },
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
      const orderId = notification.documentAnalysis.orderId;
      const completed = notification.type === 'DOCUMENT_ANALYSIS_COMPLETED';
      const failure = completed
        ? null
        : describeAnalysisFailure(
            notification.documentAnalysis.failureCode,
            notification.documentAnalysis.paperSizes,
          );
      const text =
        failure === null
          ? 'Анализ DOCX завершён. Откройте заказ, чтобы посмотреть сводку.'
          : `⚠️ Анализ DOCX не удался\n\n${failure.reason}\n${failure.action}`;
      const inline_keyboard =
        failure === null
          ? [
              [
                {
                  text: '📦 Открыть заказ',
                  callback_data: `event:order:${orderId}`,
                },
              ],
              [{ text: '🏠 Главное меню', callback_data: 'event:home' }],
            ]
          : [
              ...(failure.retryable
                ? [
                    [
                      {
                        text: '🔄 Повторить анализ',
                        callback_data: `event:reanalyze:${orderId}`,
                      },
                    ],
                  ]
                : []),
              [
                {
                  text: '📎 Заменить DOCX',
                  callback_data: `event:redoc:${orderId}`,
                },
              ],
              [
                {
                  text: '📝 Как оформить Word',
                  callback_data: 'event:wordguide',
                },
              ],
              [{ text: '🏠 Главное меню', callback_data: 'event:home' }],
            ];
      if (completed && notification.attempts === 0) {
        // The client sees the result before choosing and paying: page 1
        // written by the compiler. Best-effort — never blocks the message.
        await this.sendAnalysisPreview(
          notification.user.telegramId.toString(),
          orderId,
        );
      }
      await this.bot.telegram.sendMessage(
        notification.user.telegramId.toString(),
        text,
        { reply_markup: { inline_keyboard } },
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

  private async sendAnalysisPreview(
    chatId: string,
    orderId: string,
  ): Promise<void> {
    if (
      this.bot === undefined ||
      typeof this.botService.orderPreviewPhoto !== 'function'
    ) {
      return;
    }
    try {
      const photo = await Promise.race([
        this.botService.orderPreviewPhoto(orderId),
        new Promise<null>((resolve) => {
          setTimeout(() => resolve(null), 45_000).unref();
        }),
      ]);
      if (photo === null) return;
      await this.bot.telegram.sendPhoto(
        chatId,
        Input.fromBuffer(photo.body, photo.filename),
        { caption: photo.caption },
      );
    } catch {
      this.logger.warn(
        { orderId, errorCode: 'ANALYSIS_PREVIEW_SEND_FAILED' },
        'Analysis preview delivery failed',
      );
    }
  }

  private async runNotificationDelivery(): Promise<void> {
    try {
      await this.deliverPendingNotification();
      await this.deliverBotNotification();
      await this.deliverPendingPaymentNotification();
      await this.deliverInvoiceExpiredNotification();
      await this.deliverPendingDeliveryNotification();
    } catch {
      this.logger.warn(
        { errorCode: 'TELEGRAM_NOTIFICATION_WORKER_FAILED' },
        'Telegram notification worker failed',
      );
    }
  }

  private async deliverBotNotification(): Promise<void> {
    if (this.bot === undefined || this.prisma === undefined) return;
    const staleBefore = new Date(Date.now() - 5 * 60 * 1_000);
    const notification = await this.prisma.botNotification.findFirst({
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
    const claimed = await this.prisma.botNotification.updateMany({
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
      const payload = isRecord(notification.payload)
        ? notification.payload
        : {};
      let text: string;
      let inlineKeyboard: Array<Array<{ text: string; callback_data: string }>>;
      if (notification.type === 'DRAWING_ASSESSMENT_REQUIRED') {
        const analysisId =
          typeof payload.analysisId === 'string' ? payload.analysisId : '';
        const count =
          typeof payload.count === 'number' &&
          Number.isSafeInteger(payload.count)
            ? payload.count
            : 0;
        const orderPublicId =
          typeof payload.orderPublicId === 'string'
            ? payload.orderPublicId
            : '—';
        text = `<b>🖼 Нужна оценка рисунков</b>\n\nЗаказ: <code>${escapeHtml(orderPublicId)}</code>\nОбъектов: ${count}. Оцени каждый объект; внутренние ID клиенту не показываются.`;
        inlineKeyboard = Array.from(
          { length: Math.min(count, 20) },
          (_, index) => [
            {
              text: `${index + 1}. Эскиз · простой`,
              callback_data: `admin:draw:${analysisId}:${index}:S:S`,
            },
            {
              text: `${index + 1}. Эскиз · средний`,
              callback_data: `admin:draw:${analysisId}:${index}:S:M`,
            },
          ],
        );
        for (let index = 0; index < Math.min(count, 20); index += 1) {
          inlineKeyboard.push([
            {
              text: `${index + 1}. Эскиз · сложный`,
              callback_data: `admin:draw:${analysisId}:${index}:S:C`,
            },
          ]);
          inlineKeyboard.push([
            {
              text: `${index + 1}. Чертёж · простой`,
              callback_data: `admin:draw:${analysisId}:${index}:D:S`,
            },
            {
              text: `${index + 1}. Чертёж · средний`,
              callback_data: `admin:draw:${analysisId}:${index}:D:M`,
            },
            {
              text: `${index + 1}. Чертёж · сложный`,
              callback_data: `admin:draw:${analysisId}:${index}:D:C`,
            },
          ]);
        }
      } else if (notification.type === 'ARCHIVE_READY') {
        const archiveId =
          typeof payload.archiveId === 'string' ? payload.archiveId : '';
        const publicId =
          typeof payload.orderPublicId === 'string'
            ? payload.orderPublicId
            : '—';
        const version =
          typeof payload.version === 'number' ? payload.version : null;
        const sizeBytes =
          typeof payload.sizeBytes === 'number' ? payload.sizeBytes : null;
        text = [
          `🗄 <b>Архив заказа <code>#${escapeHtml(publicId)}</code> готов</b>`,
          '',
          `ZIP${version === null ? '' : ` · версия ${version}`}${sizeBytes === null ? '' : ` · ${(sizeBytes / 1024 / 1024).toFixed(1)} МБ`}`,
          'Заказ передан клиенту. Скачайте архив и подтвердите получение.',
        ].join('\n');
        inlineKeyboard = [
          [{ text: '⬇️ Скачать ZIP', callback_data: `a:d:${archiveId}` }],
          [{ text: '🗄 Все архивы', callback_data: 'admin:archive' }],
        ];
      } else if (notification.type === 'DRAWING_ASSESSMENT_COMPLETED') {
        const orderId =
          typeof payload.orderId === 'string' ? payload.orderId : '';
        text =
          '<b>✅ Рисунки оценены</b>\n\nМожно продолжить оформление и получить точный расчёт.';
        inlineKeyboard =
          orderId === ''
            ? []
            : [
                [
                  {
                    text: 'Продолжить заказ',
                    callback_data: `event:order:${orderId}`,
                  },
                ],
              ];
      } else if (notification.type === 'CAPACITY_REVIEW_REQUIRED') {
        const requestId =
          typeof payload.requestId === 'string' ? payload.requestId : '';
        text =
          '<b>📅 Нужна ручная проверка срока</b>\n\nПроверь очередь и выбери решение. Оплата клиента остаётся закрытой до подтверждения.';
        inlineKeyboard =
          requestId === ''
            ? []
            : [
                [
                  {
                    text: '✅ Подтвердить',
                    callback_data: `admin:cap:${requestId}:approve`,
                  },
                ],
                [
                  {
                    text: '📅 Предложить +1 день',
                    callback_data: `admin:cap:${requestId}:alternative`,
                  },
                ],
                [
                  {
                    text: '❌ Отклонить',
                    callback_data: `admin:cap:${requestId}:reject`,
                  },
                ],
              ];
      } else if (notification.type === 'CAPACITY_REVIEW_APPROVED') {
        const orderId =
          typeof payload.orderId === 'string' ? payload.orderId : '';
        text =
          '<b>✅ Срок подтверждён</b>\n\nПродолжите заказ: расчёт и оплата теперь доступны в пределах срока резерва.';
        inlineKeyboard =
          orderId === ''
            ? []
            : [
                [
                  {
                    text: 'Продолжить заказ',
                    callback_data: `event:order:${orderId}`,
                  },
                ],
              ];
      } else if (notification.type === 'CAPACITY_REVIEW_DECIDED') {
        const orderId =
          typeof payload.orderId === 'string' ? payload.orderId : '';
        const alternative =
          typeof payload.alternativeDeadline === 'string'
            ? new Date(payload.alternativeDeadline)
            : null;
        text =
          alternative === null
            ? '<b>Срок не подтверждён</b>\n\nВыберите другую дату или обычную обработку.'
            : `<b>Предложен другой срок</b>\n\nБлижайший вариант: ${escapeHtml(alternative.toLocaleString('ru-RU', { timeZone: 'Asia/Bishkek' }))}.`;
        inlineKeyboard =
          orderId === '' || alternative === null
            ? []
            : [
                [
                  {
                    text: 'Принять предложенный срок',
                    callback_data: `order:deadline:${orderId}:${alternative.getTime()}`,
                  },
                ],
              ];
      } else if (notification.type === 'HANDWRITING_READY') {
        const name =
          typeof payload.profileName === 'string'
            ? payload.profileName
            : 'Мой шрифт';
        const profileId =
          typeof payload.profileId === 'string' ? payload.profileId : '';
        text = `<b>✅ Шрифт готов</b>\n\n«${escapeHtml(name)}» прошёл проверку и подготовлен для compiler. Он появится в заказе после публикации правила цены.`;
        inlineKeyboard = [
          ...(profileId === ''
            ? []
            : [
                [
                  {
                    text: '✍️ Открыть шрифт',
                    callback_data: `handwriting:view:${profileId}`,
                  },
                ],
              ]),
          [{ text: '🏠 Главное меню', callback_data: 'event:home' }],
        ];
      } else if (notification.type === 'HANDWRITING_PREVIEW_READY') {
        const profileId =
          typeof payload.profileId === 'string' ? payload.profileId : '';
        const profileName =
          typeof payload.profileName === 'string'
            ? payload.profileName
            : 'Мой почерк';
        text = `<b>👀 Предварительный почерк готов</b>\n\n«${escapeHtml(profileName)}» прошёл автоматическую проверку. Открой результат, посмотри демонстрационный текст и подтверди или отправь образцы повторно.`;
        inlineKeyboard =
          profileId === ''
            ? []
            : [
                [
                  {
                    text: '✍️ Посмотреть результат',
                    callback_data: `handwriting:view:${profileId}`,
                  },
                ],
              ];
      } else if (notification.type === 'HANDWRITING_NEEDS_CORRECTION') {
        const profileId =
          typeof payload.profileId === 'string' ? payload.profileId : '';
        const problems = Array.isArray(payload.problems)
          ? payload.problems
              .flatMap((problem) => (isRecord(problem) ? [problem] : []))
              .slice(0, 12)
          : [];
        const precheck = payload.stage === 'PRECHECK';
        const retriesExhausted = payload.retriesExhausted === true;
        text = [
          precheck
            ? '<b>⚠️ Шаблон не прошёл проверку</b>'
            : '<b>⚠️ Нужны исправленные образцы</b>',
          '',
          precheck
            ? 'Мы ещё ничего не списали: исправь PDF и отправь его снова.'
            : 'Автоматическая проверка не смогла надёжно построить несколько символов:',
          ...problems.map((problem) => {
            const where =
              typeof problem.page === 'number'
                ? `Страница ${problem.page}`
                : 'Документ';
            const character =
              typeof problem.character === 'string'
                ? ` · «${escapeHtml(problem.character)}»`
                : '';
            const code =
              typeof problem.code === 'string' ? problem.code : 'INVALID';
            return `• ${where}${character}: ${escapeHtml(handwritingProblemLabel(code))}`;
          }),
          '',
          retriesExhausted
            ? 'Бесплатные повторные загрузки закончились. Свяжитесь с поддержкой — оплата сохранена, администратор уже уведомлён.'
            : 'Пересними указанные страницы при ровном освещении, не обрезая контрольные метки, и отправь один PDF повторно.',
        ].join('\n');
        inlineKeyboard =
          profileId === ''
            ? []
            : retriesExhausted
              ? [[{ text: '💬 Поддержка', callback_data: 'menu:support' }]]
              : [
                  [
                    {
                      text: '📎 Исправить образцы',
                      callback_data: `handwriting:retry:${profileId}`,
                    },
                  ],
                ];
      } else if (notification.type === 'HANDWRITING_PRECHECK_PASSED') {
        const profileId =
          typeof payload.profileId === 'string' ? payload.profileId : '';
        const profileName =
          typeof payload.profileName === 'string'
            ? payload.profileName
            : 'Мой шрифт';
        const price =
          typeof payload.setupPriceKgs === 'string'
            ? formatKgs(payload.setupPriceKgs)
            : null;
        if (payload.setupPaid === true) {
          text = `<b>✅ Шаблон принят</b>\n\n«${escapeHtml(profileName)}»: подготовка уже оплачена, создаём шрифт и пришлём превью.`;
          inlineKeyboard = [];
        } else {
          text = [
            '<b>✍️ Создание своего шрифта · 4 из 5</b>',
            '',
            `✅ Шаблон «${escapeHtml(profileName)}» принят. Чтобы мы создали шрифт, оплати подготовку${price === null ? '' : `: ${price}`}.`,
            'Оплата — при оформлении заказа с этим шрифтом.',
            '',
            '<i>Заказ можно оформить после отправки PDF, но производство начнётся только после подтверждения шрифта.</i>',
          ].join('\n');
          inlineKeyboard = [
            [
              {
                text: '🛒 Оформить заказ с этим шрифтом',
                callback_data: 'menu:new_order',
              },
            ],
            [{ text: '✍️ Мои шрифты', callback_data: 'menu:handwritings' }],
          ];
        }
        if (profileId !== '') {
          inlineKeyboard.push([
            {
              text: '✍️ Открыть шрифт',
              callback_data: `handwriting:view:${profileId}`,
            },
          ]);
        }
      } else if (notification.type === 'HANDWRITING_PAYMENT_CONFIRMED') {
        const profileId =
          typeof payload.profileId === 'string' ? payload.profileId : '';
        const profileName =
          typeof payload.profileName === 'string'
            ? payload.profileName
            : 'Мой шрифт';
        text =
          payload.generationStarted === true
            ? `<b>✍️ Создание своего шрифта · 5 из 5</b>\n\n⏳ Оплата подготовки «${escapeHtml(profileName)}» получена — создаём шрифт (обычно до 15 минут). Пришлём превью для подтверждения.`
            : `<b>✅ Оплата подготовки получена</b>\n\n«${escapeHtml(profileName)}»: повторные загрузки шаблона теперь бесплатны. Как только PDF пройдёт проверку, создадим шрифт.`;
        inlineKeyboard =
          profileId === ''
            ? []
            : [
                [
                  {
                    text: '✍️ Открыть шрифт',
                    callback_data: `handwriting:view:${profileId}`,
                  },
                ],
              ];
      } else if (notification.type === 'HANDWRITING_SETUP_FAILED') {
        const profileId =
          typeof payload.profileId === 'string' ? payload.profileId : '';
        const profileName =
          typeof payload.profileName === 'string' ? payload.profileName : '—';
        const ownerId =
          typeof payload.ownerId === 'string' ? payload.ownerId : '—';
        const errorCode =
          typeof payload.errorCode === 'string' ? payload.errorCode : '—';
        text = `<b>⚠️ Оплаченный шрифт не обработан</b>\n\nШрифт «${escapeHtml(profileName)}» клиента <code>${escapeHtml(ownerId)}</code> оплачен, но не обработан: <code>${escapeHtml(errorCode)}</code>.`;
        inlineKeyboard =
          profileId === ''
            ? []
            : [
                [
                  {
                    text: '✍️ Карточка шрифта',
                    callback_data: `admin:catalog:handwriting:${profileId}`,
                  },
                ],
              ];
      } else if (notification.type === 'HANDWRITING_PDF_RECEIVED') {
        const profileId =
          typeof payload.profileId === 'string' ? payload.profileId : '';
        const profileName =
          typeof payload.profileName === 'string'
            ? payload.profileName
            : 'Индивидуальный шрифт';
        const clientReference =
          typeof payload.clientReference === 'string'
            ? payload.clientReference
            : '—';
        text = [
          '<b>📄 Получен образец почерка</b>',
          '',
          `Шрифт: ${escapeHtml(profileName)}`,
          `Клиент: <code>${escapeHtml(clientReference)}</code>`,
          `Страниц: ${typeof payload.pageCount === 'number' ? payload.pageCount : '—'}`,
          '',
          'Подготовь TTF утверждённым локальным инструментом. Не передавай PDF неизвестным внешним сервисам.',
        ].join('\n');
        inlineKeyboard =
          profileId === ''
            ? []
            : [
                [
                  {
                    text: '📄 Скачать образец',
                    callback_data: `admin:font:pdf:${profileId}`,
                  },
                ],
                [
                  {
                    text: '🔤 Загрузить TTF',
                    callback_data: `admin:font:ttf:${profileId}`,
                  },
                ],
              ];
      } else if (
        notification.type === 'SUPPORT_TICKET_CREATED' ||
        notification.type === 'SUPPORT_USER_REPLY'
      ) {
        const ticketId =
          typeof payload.ticketId === 'string' ? payload.ticketId : '';
        const publicId =
          typeof payload.publicId === 'string' ? payload.publicId : 'HW-SUP';
        const body = typeof payload.text === 'string' ? payload.text : '';
        text = [
          `<b>📩 ${notification.type === 'SUPPORT_TICKET_CREATED' ? 'Новое обращение' : 'Ответ клиента'} ${escapeHtml(publicId)}</b>`,
          '',
          ...(typeof payload.clientReference === 'string'
            ? [`Клиент: <code>${escapeHtml(payload.clientReference)}</code>`]
            : []),
          ...(typeof payload.orderPublicId === 'string'
            ? [`Заказ: <code>${escapeHtml(payload.orderPublicId)}</code>`]
            : []),
          '',
          escapeHtml(body),
        ].join('\n');
        inlineKeyboard =
          ticketId === ''
            ? []
            : [
                [
                  {
                    text: '↩️ Ответить',
                    callback_data: `admin:support:reply:${ticketId}`,
                  },
                ],
                [
                  {
                    text: '✅ Закрыть обращение',
                    callback_data: `admin:support:close:${ticketId}`,
                  },
                ],
              ];
      } else if (notification.type === 'SUPPORT_ADMIN_REPLY') {
        const ticketId =
          typeof payload.ticketId === 'string' ? payload.ticketId : '';
        const publicId =
          typeof payload.publicId === 'string' ? payload.publicId : 'HW-SUP';
        const body = typeof payload.text === 'string' ? payload.text : '';
        text = `<b>↩️ Ответ поддержки ${escapeHtml(publicId)}</b>\n\n${escapeHtml(body)}`;
        inlineKeyboard =
          ticketId === ''
            ? []
            : [
                [
                  {
                    text: '↩️ Ответить',
                    callback_data: `support:reply:${ticketId}`,
                  },
                ],
                [
                  {
                    text: '📋 Открыть обращение',
                    callback_data: `support:view:${ticketId}`,
                  },
                ],
              ];
      } else if (notification.type === 'SUPPORT_TICKET_CLOSED') {
        const publicId =
          typeof payload.publicId === 'string' ? payload.publicId : 'HW-SUP';
        text = `<b>✅ Обращение ${escapeHtml(publicId)} закрыто</b>\n\nЕсли появится новый вопрос, создай новое обращение.`;
        inlineKeyboard = [
          [{ text: '📞 Новое обращение', callback_data: 'menu:support' }],
        ];
      } else if (notification.type === 'CATALOG_READINESS_ALERT') {
        const issues: Record<string, unknown>[] = Array.isArray(payload.issues)
          ? payload.issues
              .flatMap((issue) => (isRecord(issue) ? [issue] : []))
              .slice(0, 8)
          : [];
        text = [
          '<b>⚠️ Каталог требует настройки</b>',
          '',
          payload.ready === true
            ? 'Стандартный заказ доступен, но часть возможностей ограничена.'
            : 'Клиенты сейчас не могут полностью оформить стандартный заказ.',
          '',
          ...issues.map((issue, index) => {
            const title =
              typeof issue.title === 'string'
                ? issue.title
                : 'Проблема каталога';
            return `${index + 1}. ${issue.severity === 'WARNING' ? '⚠️' : '❌'} ${escapeHtml(title)}`;
          }),
          '',
          'Исправь блокирующие пункты — бот проверит состояние повторно.',
        ].join('\n');
        inlineKeyboard = [
          ...issues.flatMap((issue) => {
            if (
              typeof issue.repairAction !== 'string' ||
              typeof issue.repairLabel !== 'string'
            ) {
              return [];
            }
            return [
              [
                {
                  text: issue.repairLabel,
                  callback_data: issue.repairAction,
                },
              ],
            ];
          }),
          [
            {
              text: '🔄 Проверить снова',
              callback_data: 'admin:catalog:readiness',
            },
          ],
        ];
      } else if (notification.type === 'CATALOG_READINESS_RESOLVED') {
        const titles = Array.isArray(payload.titles)
          ? payload.titles.filter(
              (title): title is string => typeof title === 'string',
            )
          : [];
        text = [
          '<b>✅ Проблема каталога исправлена</b>',
          '',
          ...titles.slice(0, 8).map((title) => `• ${escapeHtml(title)}`),
          '',
          'Состояние перечитано из базы без перезапуска.',
        ].join('\n');
        inlineKeyboard = [
          [
            {
              text: '🩺 Проверить каталог',
              callback_data: 'admin:catalog:readiness',
            },
          ],
        ];
      } else if (notification.type === 'PAYMENT_METHOD_CONFIG_CHANGED') {
        const method =
          payload.method === 'USDT_TRC20' ? 'USDT TRC20' : 'банковская карта';
        const version =
          typeof payload.version === 'number' ? payload.version : '—';
        const changedAt =
          typeof payload.changedAt === 'string'
            ? formatBishkekDate(new Date(payload.changedAt))
            : '';
        text = `🔐 Изменены реквизиты: ${escapeHtml(method)}, версия ${version}, ${escapeHtml(changedAt)}\n\nЕсли это были не вы, откройте историю и сохраните предыдущее значение новой версией.`;
        inlineKeyboard = [
          [{ text: '🕘 История', callback_data: 'admin:paycfg:history' }],
          [{ text: '⚙️ Способы оплаты', callback_data: 'admin:paycfg' }],
        ];
      } else if (notification.type === 'USDT_RATE_REMINDER') {
        const rate = typeof payload.rate === 'string' ? payload.rate : null;
        const date = typeof payload.date === 'string' ? payload.date : '';
        const relative = (value: unknown): string => {
          if (typeof value !== 'string') return '—';
          const at = new Date(value);
          const day = bishkekDateKey(at);
          const time = formatBishkekDate(at).slice(-5);
          if (day === date) return `сегодня в ${time}`;
          if (bishkekDateKey(new Date(at.getTime() + 86_400_000)) === date) {
            return `вчера в ${time}`;
          }
          return formatBishkekDate(at);
        };
        const shownRate = rate === null ? null : formatRate(rate);
        text =
          shownRate === null
            ? '<b>💱 Курс USDT на сегодня</b>\n\nКурс не задан — клиенты сейчас не видят USDT\n\nВведите курс по вашим P2P-мерчантам.'
            : [
                '<b>💱 Курс USDT на сегодня</b>',
                '',
                `Текущий курс: 1 USDT = ${shownRate} KGS (введён ${relative(payload.rateCreatedAt)})`,
                `Действует до: ${relative(payload.validUntil).replace(' в ', ' ')}`,
                '',
                'Введите курс по вашим P2P-мерчантам.',
              ].join('\n');
        inlineKeyboard = [
          [
            {
              text: '💱 Ввести новый курс',
              callback_data: 'admin:paycfg:rate',
            },
          ],
          ...(shownRate === null
            ? []
            : [
                [
                  {
                    text: `✅ Оставить ${shownRate}`,
                    callback_data: 'admin:paycfg:rate:keep',
                  },
                ],
              ]),
        ];
      } else if (
        notification.type === 'PRODUCTION_JOB_QUEUED' ||
        notification.type === 'PRODUCTION_COMPILATION_READY'
      ) {
        const jobId =
          typeof payload.productionJobId === 'string'
            ? payload.productionJobId
            : '';
        const publicId =
          typeof payload.orderPublicId === 'string'
            ? payload.orderPublicId
            : '—';
        const errorCode =
          typeof payload.errorCode === 'string' ? payload.errorCode : null;
        const errorDetail =
          typeof payload.errorDetail === 'string' ? payload.errorDetail : null;
        const errorLine =
          errorCode === null
            ? ''
            : ` <code>${escapeHtml(errorCode)}</code>${errorDetail === null ? '' : `\n${escapeHtml(errorDetail)}`}`;
        if (notification.type === 'PRODUCTION_JOB_QUEUED') {
          const compilation =
            payload.compilation === 'STARTED'
              ? 'запущена'
              : payload.compilation === 'FAILED'
                ? `ошибка${errorLine}`
                : 'запускается вручную';
          text = `🏭 Заказ <code>#${escapeHtml(publicId)}</code> оплачен и поставлен в производство.\nКомпиляция: ${compilation}`;
        } else {
          const autoNc =
            payload.autoNc === 'GENERATED'
              ? `\nNC создан автоматически — проверьте файлы и запустите печать вручную.${
                  Array.isArray(payload.pageShiftNotes)
                    ? payload.pageShiftNotes
                        .filter(
                          (note): note is string => typeof note === 'string',
                        )
                        .map((note) => `\n${escapeHtml(note)}`)
                        .join('')
                    : ''
                }`
              : payload.autoNc === 'FAILED'
                ? `\nАвтогенерация NC: ошибка${errorLine}`
                : payload.autoNc === 'SKIPPED'
                  ? `\nАвтогенерация NC пропущена:${errorLine}`
                  : '';
          text = `✅ Заказ <code>#${escapeHtml(publicId)}</code>: компиляция готова, можно создавать NC.${autoNc}`;
        }
        inlineKeyboard = [
          [
            {
              text: '🏭 Открыть задание',
              callback_data: `event:pjob:${jobId}`,
            },
          ],
        ];
      } else {
        throw new Error('UNSUPPORTED_BOT_NOTIFICATION');
      }
      await this.bot.telegram.sendMessage(
        notification.user.telegramId.toString(),
        text,
        {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: inlineKeyboard },
        },
      );
      await this.prisma.botNotification.update({
        where: { id: notification.id },
        data: {
          status: TelegramNotificationStatus.SENT,
          lockedAt: null,
        },
      });
    } catch {
      const exhausted = notification.attempts + 1 >= 5;
      await this.prisma.botNotification.update({
        where: { id: notification.id },
        data: {
          status: exhausted
            ? TelegramNotificationStatus.FAILED
            : TelegramNotificationStatus.PENDING,
          lockedAt: null,
          lastErrorCode: 'BOT_NOTIFICATION_SEND_FAILED',
          availableAt: new Date(Date.now() + 30_000),
        },
      });
    }
  }

  private async deliverPendingPaymentNotification(): Promise<void> {
    if (this.bot === undefined || this.prisma === undefined) return;
    const staleBefore = new Date(Date.now() - 5 * 60_000);
    const job = await this.prisma.paymentJob.findFirst({
      where: {
        type: {
          in: [
            PaymentJobType.SEND_PAYMENT_REVIEW_NOTIFICATION,
            PaymentJobType.SEND_PAYMENT_RESULT_NOTIFICATION,
          ],
        },
        attempts: { lt: 5 },
        availableAt: { lte: new Date() },
        OR: [
          { status: PaymentJobStatus.PENDING },
          {
            status: PaymentJobStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
      include: {
        paymentAttempt: {
          include: {
            invoice: {
              include: {
                order: { include: { user: { select: { telegramId: true } } } },
              },
            },
          },
        },
      },
    });
    if (job?.paymentAttempt === null || job?.paymentAttempt === undefined) {
      return;
    }
    const claimed = await this.prisma.paymentJob.updateMany({
      where: {
        id: job.id,
        attempts: job.attempts,
        OR: [
          { status: PaymentJobStatus.PENDING },
          {
            status: PaymentJobStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
        ],
      },
      data: {
        status: PaymentJobStatus.PROCESSING,
        attempts: { increment: 1 },
        lockedAt: new Date(),
        lastErrorCode: null,
      },
    });
    if (claimed.count !== 1) return;
    const attempt = job.paymentAttempt;
    try {
      if (job.type === PaymentJobType.SEND_PAYMENT_REVIEW_NOTIFICATION) {
        if (this.adminTelegramId === undefined) {
          throw new Error('TELEGRAM_ADMIN_ID_UNAVAILABLE');
        }
        await this.bot.telegram.sendMessage(
          this.adminTelegramId,
          `Новая оплата ожидает проверки. Заказ ${attempt.invoice.order.publicId.slice(0, 8)}.`,
          {
            reply_markup: {
              inline_keyboard: [
                [
                  {
                    text: '💳 Проверить оплату',
                    callback_data: `admin:pay:view:${attempt.id}`,
                  },
                ],
              ],
            },
          },
        );
      } else if (
        attempt.status === PaymentAttemptStatus.REJECTED &&
        attempt.rejectionReasonCode === PaymentRejectionReason.AMOUNT_MISMATCH
      ) {
        await this.bot.telegram.sendMessage(
          attempt.invoice.order.user.telegramId.toString(),
          `❌ ${BOT_MESSAGES.PAYMENT_AMOUNT_MISMATCH}.\n\n${BOT_MESSAGES.PAYMENT_TERMS}`,
          {
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [
                  {
                    text: '💳 Новый счёт',
                    callback_data: `event:reinvoice:${attempt.invoice.orderId}`,
                  },
                ],
                [
                  {
                    text: '📦 Открыть заказ',
                    callback_data: `event:order:${attempt.invoice.orderId}`,
                  },
                ],
              ],
            },
          },
        );
      } else {
        const confirmed = attempt.status === PaymentAttemptStatus.CONFIRMED;
        await this.bot.telegram.sendMessage(
          attempt.invoice.order.user.telegramId.toString(),
          confirmed
            ? paymentConfirmedText(attempt.invoice.order)
            : `❌ Оплата отклонена.${attempt.rejectionMessage === null ? '' : ` ${attempt.rejectionMessage}`}`,
          {
            reply_markup: {
              inline_keyboard: [
                [
                  {
                    text: '📦 Открыть заказ',
                    callback_data: `event:order:${attempt.invoice.orderId}`,
                  },
                ],
              ],
            },
          },
        );
      }
      await this.prisma.paymentJob.update({
        where: { id: job.id },
        data: {
          status: PaymentJobStatus.COMPLETED,
          lockedAt: null,
          lastErrorCode: null,
        },
      });
    } catch {
      const exhausted = job.attempts + 1 >= 5;
      await this.prisma.paymentJob.update({
        where: { id: job.id },
        data: {
          status: exhausted
            ? PaymentJobStatus.FAILED
            : PaymentJobStatus.PENDING,
          lockedAt: null,
          lastErrorCode: 'TELEGRAM_PAYMENT_NOTIFICATION_FAILED',
          availableAt: new Date(Date.now() + 30_000),
        },
      });
    }
  }

  private async deliverInvoiceExpiredNotification(): Promise<void> {
    if (this.bot === undefined || this.prisma === undefined) return;
    const message = await this.prisma.outboxMessage.findFirst({
      where: {
        eventType: 'invoice.expired.v1',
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
      },
      data: { attempts: { increment: 1 } },
    });
    if (claimed.count !== 1) return;
    try {
      const payload = isRecord(message.payload) ? message.payload : null;
      const invoiceId = payload?.invoiceId;
      if (typeof invoiceId !== 'string') throw new Error('Invalid payload');
      const invoice = await this.prisma.invoice.findUnique({
        where: { id: invoiceId },
        include: {
          order: { include: { user: { select: { telegramId: true } } } },
        },
      });
      if (invoice === null) throw new Error('Invoice not found');
      await this.bot.telegram.sendMessage(
        invoice.order.user.telegramId.toString(),
        '⌛ Время оплаты истекло. Заказ закрыт, временный документ будет удалён. Для нового расчёта начни оформление заново и снова загрузи DOCX.',
        {
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: '📝 Оформить новый заказ',
                  callback_data: 'menu:new_order',
                },
              ],
            ],
          },
        },
      );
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
            ? 'INVOICE_EXPIRY_NOTIFICATION_EXHAUSTED'
            : 'INVOICE_EXPIRY_NOTIFICATION_FAILED',
        },
      });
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
      let replyMarkup: InlineKeyboardMarkup | undefined;
      if (type === 'SEND_PROPOSAL' && proposal?.status === 'PROPOSED') {
        text = [
          'Предложена встреча.',
          formatDeliveryInterval(proposal),
          `Место: ${proposal.location}`,
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [
            [
              {
                text: '✅ Принять',
                callback_data: `delivery:accept:${proposal.id}:${proposal.version}`,
              },
              {
                text: 'Отклонить',
                callback_data: `delivery:decline:${proposal.id}:${proposal.version}`,
              },
            ],
            [{ text: '🏠 Главное меню', callback_data: 'event:home' }],
          ],
        };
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
        text =
          'Администратор подтвердил передачу. Подтвердите получение кнопкой ниже.';
        replyMarkup = {
          inline_keyboard: [
            [
              {
                text: '✅ Подтвердить получение',
                callback_data: `delivery:confirm:${delivery.id}`,
              },
            ],
            [{ text: '🏠 Главное меню', callback_data: 'event:home' }],
          ],
        };
      }
      if (text !== null) {
        await this.bot.telegram.sendMessage(
          delivery.order.user.telegramId.toString(),
          text,
          replyMarkup === undefined ? {} : { reply_markup: replyMarkup },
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
