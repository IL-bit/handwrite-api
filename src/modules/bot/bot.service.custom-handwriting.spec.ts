import { Readable } from 'node:stream';
import { ServiceUnavailableException } from '@nestjs/common';
import { jest } from '@jest/globals';
import {
  HandwritingPreparationStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { BOT_CALLBACKS } from './bot.constants.js';
import { BotService, type BotResponse } from './bot.service.js';

const CLIENT_TG = 700_000_001;
let sequence = 80_000;

function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

function text(value: string) {
  sequence += 1;
  return {
    update_id: sequence,
    message: {
      message_id: sequence,
      from: { id: CLIENT_TG, is_bot: false, first_name: 'К' },
      chat: { id: CLIENT_TG, type: 'private' },
      date: 1,
      text: value,
    },
  };
}

function callback(data: string) {
  sequence += 1;
  return {
    update_id: sequence,
    callback_query: {
      id: `cb-${sequence}`,
      from: { id: CLIENT_TG, is_bot: false, first_name: 'К' },
      chat_instance: 'x',
      data,
    },
  };
}

function pdfDocument() {
  sequence += 1;
  return {
    update_id: sequence,
    message: {
      message_id: sequence,
      from: { id: CLIENT_TG, is_bot: false, first_name: 'К' },
      chat: { id: CLIENT_TG, type: 'private' },
      date: 1,
      document: {
        file_id: `file-${sequence}`,
        file_name: 'filled.pdf',
        mime_type: 'application/pdf',
        file_size: 2_000,
      },
    },
  };
}

function harness(
  options: {
    setupPrice?: string | null;
    templateSentAt?: Date | null;
    paidAt?: Date | null;
    acceptedStatus?: HandwritingPreparationStatus;
    engineEnabled?: boolean;
  } = {},
) {
  let session: Record<string, unknown> | null = null;
  const prisma = {
    processedTelegramUpdate: {
      create: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    botSession: {
      findFirst: asyncFn(() => session),
      upsert: asyncFn(
        (args: { create: Record<string, unknown> }) =>
          (session = { ...args.create, screenMessageId: null, version: 1 }),
      ),
      deleteMany: asyncFn(() => {
        session = null;
        return { count: 1 };
      }),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
  };
  const users = {
    upsertTelegramUser: asyncFn(() => ({
      id: 'user-id',
      telegramId: BigInt(CLIENT_TG),
      role: UserRole.CLIENT,
      isBlocked: false,
    })),
  };
  const templateSentAt =
    options.templateSentAt === undefined ? new Date() : options.templateSentAt;
  const customHandwriting = {
    engineAvailable: jest.fn(() => options.engineEnabled ?? true),
    setupPrice: asyncFn(() =>
      options.setupPrice === undefined ? '1500.00' : options.setupPrice,
    ),
    create: asyncFn(() => ({ id: 'profile-a', name: 'Мой почерк' })),
    sendTemplate: asyncFn(() => ({
      body: Buffer.from('%PDF-1.7'),
      version: 'HW-SFF-3.1',
      checksum: 'a'.repeat(64),
      profileName: 'Мой почерк',
    })),
    getOwn: asyncFn(() => ({
      id: 'profile-a',
      name: 'Мой почерк',
      status: 'DRAFT',
      preparation: {
        id: 'preparation-a',
        status: HandwritingPreparationStatus.AWAITING_UPLOAD,
        templateSentAt,
        paidAt: options.paidAt ?? null,
      },
    })),
    acceptSamples: asyncFn(() => ({
      pageCount: 13,
      templateVersion: 'HW-SFF-3.1',
      status:
        options.acceptedStatus ?? HandwritingPreparationStatus.PRECHECKING,
    })),
  };
  const telegramFiles = {
    download: asyncFn(() => Readable.from(Buffer.from('%PDF-1.7'))),
  };
  const positional: unknown[] = [
    prisma,
    users,
    { canActivate: asyncFn(() => false) },
    { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  ];
  while (positional.length < 33) positional.push(undefined);
  positional[6] = telegramFiles;
  positional[25] = customHandwriting;
  const service = new (
    BotService as unknown as new (...args: unknown[]) => BotService
  )(...positional);
  return {
    customHandwriting,
    session: () => session,
    run: async (update: unknown) =>
      (await service.process(update)) as BotResponse,
  };
}

describe('custom handwriting wizard', () => {
  it('asks for the style after the font name, then sends that template (step 2 of 5)', async () => {
    const h = harness();
    await h.run(callback(BOT_CALLBACKS.HANDWRITING_CREATE));

    const choice = await h.run(text('Мой почерк'));

    expect(h.customHandwriting.create).toHaveBeenCalled();
    expect(h.customHandwriting.sendTemplate).not.toHaveBeenCalled();
    expect(choice.text).toContain('2 из 5');
    expect(choice.text).toContain('Каким почерком');
    expect(choice.document).toBeUndefined();
    expect(JSON.stringify(choice.keyboard)).toContain(
      BOT_CALLBACKS.HANDWRITING_TEMPLATE_CURSIVE,
    );
    expect(JSON.stringify(choice.keyboard)).toContain(
      BOT_CALLBACKS.HANDWRITING_TEMPLATE_PRINT,
    );

    const response = await h.run(
      callback(BOT_CALLBACKS.HANDWRITING_TEMPLATE_CURSIVE),
    );

    expect(h.customHandwriting.sendTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-id' }),
      'profile-a',
      'cursive',
    );
    expect(response.text).toContain('2 из 5');
    expect(response.text).toContain('масштабе 100%');
    expect(response.text).toContain('6 страниц');
    expect(response.text).toContain('по два раза');
    expect(response.document?.filename).toBe(
      'handwriting-template-Мой-почерк.pdf',
    );
    const keyboard = JSON.stringify(response.keyboard);
    expect(keyboard).toContain('Я заполнил');
    expect(keyboard).toContain('Прислать шаблон ещё раз');
    expect(keyboard).toContain('Отмена');
    expect(h.session()).toMatchObject({
      flowData: { step: 'template', profileId: 'profile-a' },
    });
  });

  it('does not start a font while the setup price is not published', async () => {
    const h = harness({ setupPrice: null });

    const response = await h.run(callback(BOT_CALLBACKS.HANDWRITING_CREATE));

    expect(response.text).toContain(
      'Подготовка своего шрифта временно недоступна',
    );
    expect(h.customHandwriting.create).not.toHaveBeenCalled();
  });

  it('does not start a font while the handwriting engine is disabled', async () => {
    const h = harness({ engineEnabled: false });

    const response = await h.run(callback(BOT_CALLBACKS.HANDWRITING_CREATE));

    expect(response.text).toContain('обработка почерка отключена');
    expect(response.text).not.toContain('Функция пока недоступна');
    expect(h.customHandwriting.create).not.toHaveBeenCalled();
  });

  it('shows a retry screen instead of a generic error when the template cannot be generated', async () => {
    const h = harness({ templateSentAt: null });
    h.customHandwriting.sendTemplate.mockRejectedValue(
      new ServiceUnavailableException('Handwriting worker unavailable'),
    );
    await h.run(callback(BOT_CALLBACKS.HANDWRITING_CREATE));
    await h.run(text('Мой почерк'));

    const response = await h.run(
      callback(BOT_CALLBACKS.HANDWRITING_TEMPLATE_PRINT),
    );

    expect(h.customHandwriting.acceptSamples).not.toHaveBeenCalled();
    expect(response.text).toContain('Не удалось подготовить шаблон');
    expect(response.text).not.toContain('Функция пока недоступна');
    expect(JSON.stringify(response.keyboard)).toContain(
      BOT_CALLBACKS.HANDWRITING_TEMPLATE,
    );
    expect(h.session()).toMatchObject({
      flowData: { step: 'template', profileId: 'profile-a' },
    });
  });

  it('re-sends the template instead of accepting a PDF when it was never sent', async () => {
    const h = harness({ templateSentAt: null });
    await h.run(callback(BOT_CALLBACKS.HANDWRITING_CREATE));
    await h.run(text('Мой почерк'));

    const response = await h.run(pdfDocument());

    expect(h.customHandwriting.acceptSamples).not.toHaveBeenCalled();
    // back to step 2: the style is asked, then the template is sent
    expect(response.text).toContain('2 из 5');
    expect(response.text).toContain('Сначала заполни');
    expect(response.text).toContain('Каким почерком');
  });

  it('does not accept a PDF without a published setup price', async () => {
    const h = harness();
    await h.run(callback(BOT_CALLBACKS.HANDWRITING_CREATE));
    await h.run(text('Мой почерк'));
    h.customHandwriting.setupPrice.mockResolvedValue(null);

    const response = await h.run(pdfDocument());

    expect(h.customHandwriting.acceptSamples).not.toHaveBeenCalled();
    expect(response.text).toContain('временно недоступна');
  });

  it('reports the precheck after the upload (step 4 comes with the result)', async () => {
    const h = harness();
    await h.run(callback(BOT_CALLBACKS.HANDWRITING_CREATE));
    await h.run(text('Мой почерк'));
    await h.run(callback(BOT_CALLBACKS.HANDWRITING_UPLOAD));

    const response = await h.run(pdfDocument());

    expect(h.customHandwriting.acceptSamples).toHaveBeenCalled();
    expect(response.text).toContain('Проверяем шаблон');
  });

  it('shows the awaiting-payment screen with the setup price', async () => {
    const h = harness({
      acceptedStatus: HandwritingPreparationStatus.AWAITING_PAYMENT,
    });
    await h.run(callback(BOT_CALLBACKS.HANDWRITING_CREATE));
    await h.run(text('Мой почерк'));

    const response = await h.run(pdfDocument());

    expect(response.text).toContain('4 из 5');
    expect(response.text).toContain('Шаблон «Мой почерк» принят');
    expect(response.text).toContain('1500 сом');
    expect(response.text).toContain('при оформлении заказа');
    const keyboard = JSON.stringify(response.keyboard);
    expect(keyboard).toContain('Оформить заказ с этим шрифтом');
    expect(keyboard).toContain(BOT_CALLBACKS.NEW_ORDER);
  });
});
