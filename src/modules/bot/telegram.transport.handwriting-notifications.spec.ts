import { jest } from '@jest/globals';
import { TelegramTransport } from './telegram.transport.js';

async function render(type: string, payload: Record<string, unknown>) {
  const values: Record<string, unknown> = {
    TELEGRAM_ENABLED: true,
    TELEGRAM_TRANSPORT: 'webhook',
    TELEGRAM_BOT_TOKEN: 'placeholder',
    TELEGRAM_ADMIN_ID: '900000001',
  };
  const notification = {
    id: 'n-1',
    type,
    attempts: 0,
    user: { telegramId: 42n },
    payload,
  };
  const transport = new TelegramTransport(
    { get: (key: string) => values[key] } as never,
    {} as never,
    { info: jest.fn(), warn: jest.fn() } as never,
    {
      botNotification: {
        findFirst: jest.fn(() => Promise.resolve(notification)),
        updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
        update: jest.fn(() => Promise.resolve({})),
      },
    } as never,
  );
  const telegram = (
    transport as unknown as {
      bot: {
        telegram: { sendMessage: (...args: unknown[]) => Promise<unknown> };
      };
    }
  ).bot.telegram;
  const sendMessage = jest.spyOn(telegram, 'sendMessage').mockResolvedValue({});
  await (
    transport as unknown as { deliverBotNotification(): Promise<void> }
  ).deliverBotNotification();
  const [, text, options] = sendMessage.mock.calls[0] as [
    string,
    string,
    unknown,
  ];
  return { text, keyboard: JSON.stringify(options) };
}

describe('custom handwriting notifications', () => {
  it('asks to pay the setup once the template passed the precheck', async () => {
    const { text, keyboard } = await render('HANDWRITING_PRECHECK_PASSED', {
      profileId: 'profile-a',
      profileName: 'Мой почерк',
      setupPaid: false,
      setupPriceKgs: '1500.00',
    });
    expect(text).toContain('4 из 5');
    expect(text).toContain('оплати подготовку: 1500 сом');
    expect(keyboard).toContain('menu:new_order');
    expect(keyboard).toContain('handwriting:view:profile-a');
  });

  it('confirms the setup payment and the start of generation', async () => {
    const { text } = await render('HANDWRITING_PAYMENT_CONFIRMED', {
      profileId: 'profile-a',
      profileName: 'Мой почерк',
      generationStarted: true,
    });
    expect(text).toContain('5 из 5');
    expect(text).toContain('создаём шрифт');
  });

  it('lists precheck problems including document-level ones', async () => {
    const { text, keyboard } = await render('HANDWRITING_NEEDS_CORRECTION', {
      stage: 'PRECHECK',
      profileId: 'profile-a',
      problems: [
        { page: null, character: null, code: 'PAGE_COUNT_MISMATCH' },
        { page: 2, character: null, code: 'MARKERS_NOT_FOUND' },
      ],
    });
    expect(text).toContain('Шаблон не прошёл проверку');
    expect(text).toContain('Документ: в PDF не все страницы шаблона');
    expect(text).toContain('Страница 2: не видны четыре контрольные метки');
    expect(keyboard).toContain('handwriting:retry:profile-a');
  });

  it('alerts the admin about a paid font that failed', async () => {
    const { text, keyboard } = await render('HANDWRITING_SETUP_FAILED', {
      profileId: 'profile-a',
      profileName: 'Мой почерк',
      ownerId: 'user-a',
      errorCode: 'GLYPH_CORRECTION_REQUIRED',
    });
    expect(text).toContain('оплачен, но не обработан');
    expect(text).toContain('GLYPH_CORRECTION_REQUIRED');
    expect(keyboard).toContain('admin:catalog:handwriting:profile-a');
  });
});
