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
});
