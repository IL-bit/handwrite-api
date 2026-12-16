import { jest } from '@jest/globals';
import { BOT_MESSAGES } from './bot.constants.js';
import { TelegramTransport } from './telegram.transport.js';

describe('TelegramTransport', () => {
  it('returns a safe fallback when update processing fails', async () => {
    const internalMessage = 'request failed with bot token secret';
    const values = {
      TELEGRAM_ENABLED: true,
      TELEGRAM_TRANSPORT: 'webhook',
      TELEGRAM_BOT_TOKEN: 'placeholder',
    } as const;
    const config = {
      get: jest.fn((key: keyof typeof values) => values[key]),
    };
    const botService = {
      process: jest.fn().mockRejectedValue(new Error(internalMessage)),
    };
    const logger = { info: jest.fn(), warn: jest.fn() };
    const transport = new TelegramTransport(
      config as never,
      botService as never,
      logger as never,
    );
    const telegram = (
      transport as unknown as {
        bot: {
          telegram: {
            sendMessage: (chatId: string, text: string) => Promise<unknown>;
          };
        };
      }
    ).bot.telegram;
    const sendMessage = jest
      .spyOn(telegram, 'sendMessage')
      .mockResolvedValue({});

    await transport.handleWebhookUpdate({
      update_id: 10,
      message: {
        from: { id: 42, is_bot: false, first_name: 'User' },
        chat: { id: 42, type: 'private' },
        text: '/start',
      },
    });

    expect(sendMessage).toHaveBeenCalledWith(
      '42',
      BOT_MESSAGES.TEMPORARY_ERROR,
    );
    expect(JSON.stringify(sendMessage.mock.calls)).not.toContain(
      internalMessage,
    );
  });

  it('edits the current screen and records its message id', async () => {
    const values = {
      TELEGRAM_ENABLED: true,
      TELEGRAM_TRANSPORT: 'webhook',
      TELEGRAM_BOT_TOKEN: 'placeholder',
    } as const;
    const config = { get: jest.fn((key: keyof typeof values) => values[key]) };
    const botService = {
      getActiveScreen: jest.fn().mockResolvedValue(77),
      reserveScreen: jest.fn().mockResolvedValue(4),
      rememberReservedScreen: jest.fn().mockResolvedValue(true),
      process: jest.fn().mockResolvedValue({
        chatId: '42',
        text: '<b>Новый экран</b>',
        parseMode: 'HTML',
        presentation: 'screen',
        callbackAnswer: '',
        keyboard: {
          inline_keyboard: [
            [{ text: 'Скопировать', copy_text: { text: 'full-id' } }],
          ],
        },
      }),
    };
    const transport = new TelegramTransport(
      config as never,
      botService as never,
      { info: jest.fn(), warn: jest.fn() } as never,
    );
    const telegram = (
      transport as unknown as { bot: { telegram: Record<string, jest.Mock> } }
    ).bot.telegram;
    telegram.answerCbQuery = jest.fn().mockResolvedValue(true);
    telegram.editMessageText = jest.fn().mockResolvedValue(true);
    telegram.sendMessage = jest.fn().mockResolvedValue({ message_id: 88 });

    await transport.handleWebhookUpdate({
      update_id: 11,
      callback_query: {
        id: 'callback-11',
        from: { id: 42, is_bot: false, first_name: 'User' },
        message: { message_id: 77, chat: { id: 42, type: 'private' } },
        data: 'menu:pricing',
      },
    });

    expect(telegram.answerCbQuery).toHaveBeenCalledWith('callback-11');
    expect(telegram.editMessageText).toHaveBeenCalledWith(
      '42',
      77,
      undefined,
      '<b>Новый экран</b>',
      expect.objectContaining({
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Скопировать', copy_text: { text: 'full-id' } }],
          ],
        },
      }),
    );
    expect(telegram.sendMessage).not.toHaveBeenCalled();
    expect(botService.rememberReservedScreen).toHaveBeenCalledWith(
      BigInt(42),
      77,
      4,
    );
  });

  function createTransport(botService: Record<string, unknown>) {
    const values = {
      TELEGRAM_ENABLED: true,
      TELEGRAM_TRANSPORT: 'webhook',
      TELEGRAM_BOT_TOKEN: 'placeholder',
    } as const;
    const config = { get: jest.fn((key: keyof typeof values) => values[key]) };
    const transport = new TelegramTransport(
      config as never,
      botService as never,
      { info: jest.fn(), warn: jest.fn() } as never,
    );
    const telegram = (
      transport as unknown as { bot: { telegram: Record<string, jest.Mock> } }
    ).bot.telegram;
    telegram.answerCbQuery = jest.fn().mockResolvedValue(true);
    telegram.editMessageText = jest.fn().mockResolvedValue(true);
    telegram.editMessageReplyMarkup = jest.fn().mockResolvedValue(true);
    telegram.deleteMessage = jest.fn().mockResolvedValue(true);
    telegram.sendMessage = jest.fn().mockResolvedValue({ message_id: 90 });
    return { transport, telegram };
  }

  const urgencyCallback = {
    update_id: 12,
    callback_query: {
      id: 'callback-12',
      from: { id: 42, is_bot: false, first_name: 'User' },
      message: { message_id: 77, chat: { id: 42, type: 'private' } },
      data: 'order:urgency:standard',
    },
  };

  it('answers a failed callback once and shows the failure screen', async () => {
    const { transport, telegram } = createTransport({
      getActiveScreen: jest.fn().mockResolvedValue(77),
      reserveScreen: jest.fn().mockResolvedValue(5),
      rememberReservedScreen: jest.fn().mockResolvedValue(true),
      process: jest.fn().mockResolvedValue({
        chatId: '42',
        text: '<b>⚠️ Не удалось выполнить действие</b> Код обращения: <code>HW-00000C</code>',
        parseMode: 'HTML',
        presentation: 'new-screen',
        callbackAnswer: 'Не удалось выполнить действие',
        keyboard: { inline_keyboard: [] },
      }),
    });

    await transport.handleWebhookUpdate(urgencyCallback);

    expect(telegram.answerCbQuery).toHaveBeenCalledTimes(1);
    expect(telegram.answerCbQuery).toHaveBeenCalledWith(
      'callback-12',
      'Не удалось выполнить действие',
    );
    expect(telegram.sendMessage).toHaveBeenCalledWith(
      '42',
      expect.stringContaining('Не удалось выполнить действие'),
      expect.anything(),
    );
  });

  it('answers a thrown callback once and still sends a visible message', async () => {
    const { transport, telegram } = createTransport({
      process: jest.fn().mockRejectedValue(new Error('boom')),
    });

    await transport.handleWebhookUpdate(urgencyCallback);

    expect(telegram.answerCbQuery).toHaveBeenCalledTimes(1);
    expect(telegram.answerCbQuery).toHaveBeenCalledWith(
      'callback-12',
      BOT_MESSAGES.TEMPORARY_ERROR,
    );
    expect(telegram.sendMessage).toHaveBeenCalledWith(
      '42',
      BOT_MESSAGES.TEMPORARY_ERROR,
    );
  });

  const typedAnswer = {
    update_id: 13,
    message: {
      message_id: 55,
      from: { id: 42, is_bot: false, first_name: 'User' },
      chat: { id: 42, type: 'private' },
      text: '20.11.2026 10:00',
    },
  };

  it('removes the prompt and the typed answer once the next screen is shown', async () => {
    const { transport, telegram } = createTransport({
      getActiveScreen: jest.fn().mockResolvedValue(77),
      reserveScreen: jest.fn().mockResolvedValue(6),
      rememberReservedScreen: jest.fn().mockResolvedValue(true),
      process: jest.fn().mockResolvedValue({
        chatId: '42',
        text: '<b>Срочность</b>',
        parseMode: 'HTML',
        presentation: 'screen',
      }),
    });

    await transport.handleWebhookUpdate(typedAnswer);

    expect(telegram.sendMessage).toHaveBeenCalledTimes(1);
    expect(telegram.deleteMessage).toHaveBeenCalledWith('42', 77);
    expect(telegram.deleteMessage).toHaveBeenCalledWith('42', 55);
  });

  it('keeps the typed message when the bot answers with a plain message', async () => {
    const { transport, telegram } = createTransport({
      process: jest.fn().mockResolvedValue({
        chatId: '42',
        text: 'Команда не распознана.',
      }),
    });

    await transport.handleWebhookUpdate(typedAnswer);

    expect(telegram.deleteMessage).not.toHaveBeenCalled();
  });

  it('sends the picture above its new screen, and the screen even without it', async () => {
    const { transport, telegram } = createTransport({
      process: jest.fn().mockResolvedValue({
        chatId: '42',
        text: 'Следующий шаг',
        presentation: 'new-screen',
        photo: { body: Buffer.from('png'), filename: 'p.png', caption: 'A5' },
      }),
    });
    const sent: string[] = [];
    telegram.sendPhoto = jest.fn().mockImplementation(() => {
      sent.push('photo');
      return Promise.resolve({});
    });
    telegram.sendMessage = jest.fn().mockImplementation(() => {
      sent.push('screen');
      return Promise.resolve({ message_id: 91 });
    });

    await transport.handleWebhookUpdate(urgencyCallback);
    expect(sent).toEqual(['photo', 'screen']);

    telegram.sendPhoto = jest.fn().mockRejectedValue(new Error('too big'));
    await transport.handleWebhookUpdate({ ...urgencyCallback, update_id: 14 });
    expect(sent).toEqual(['photo', 'screen', 'screen']);
  });

  it('delivers a toast-only acknowledgement instead of swallowing it', async () => {
    const { transport, telegram } = createTransport({
      process: jest.fn().mockResolvedValue({
        chatId: '42',
        callbackAnswer: 'Этот носитель сейчас недоступен.',
      }),
    });

    await transport.handleWebhookUpdate(urgencyCallback);

    expect(telegram.answerCbQuery).toHaveBeenCalledTimes(1);
    expect(telegram.answerCbQuery).toHaveBeenCalledWith(
      'callback-12',
      'Этот носитель сейчас недоступен.',
    );
  });
});
