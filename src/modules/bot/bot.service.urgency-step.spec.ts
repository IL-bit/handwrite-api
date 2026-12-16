import { ConflictException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { Prisma } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { BOT_CALLBACKS } from './bot.constants.js';
import { BotService } from './bot.service.js';

/** jest.fn whose result is always a promise, mirroring async service APIs. */
function asyncFn<A extends unknown[], R>(fn: (...args: A) => R) {
  return jest.fn((...args: A) => Promise.resolve().then(() => fn(...args)));
}

/*
 * Regression suite for docs/development/fix-order-urgency-step-stall.md:
 * after "Продолжить с обычным сроком" the client must always see either the
 * quote or a concrete reason with an action — never silence or a loop.
 */

const TELEGRAM_ID = 777_000_111;
const ORDER_ID = 'order-1';

let updateSequence = 1_000;

function callback(data: string, messageId?: number) {
  updateSequence += 1;
  return {
    update_id: updateSequence,
    callback_query: {
      id: `callback-${updateSequence}`,
      from: { id: TELEGRAM_ID, is_bot: false, first_name: 'Клиент' },
      chat_instance: 'test',
      data,
      ...(messageId === undefined
        ? {}
        : {
            message: {
              message_id: messageId,
              chat: { id: TELEGRAM_ID, type: 'private' },
            },
          }),
    },
  };
}

function text(value: string) {
  updateSequence += 1;
  return {
    update_id: updateSequence,
    message: {
      message_id: updateSequence,
      from: { id: TELEGRAM_ID, is_bot: false, first_name: 'Клиент' },
      chat: { id: TELEGRAM_ID, type: 'private' },
      date: 1,
      text: value,
    },
  };
}

/** A future Bishkek date in the bot input format (DD.MM.YYYY HH:MM). */
function futureDeadline(): { input: string; date: Date } {
  const year = new Date().getUTCFullYear() + 1;
  return {
    input: `16.11.${year} 10:00`,
    date: new Date(`${year}-11-16T10:00:00+06:00`),
  };
}

interface SessionRow {
  userId: string;
  state: string;
  orderId: string | null;
  returnState: string | null;
  flowData: unknown;
  screenMessageId: number | null;
  expiresAt: Date;
  version: number;
  screenRevision: number;
}

interface QuoteRow {
  id: string;
  orderVersion: number;
  status: string;
  breakdown: unknown;
  totalKgs: Prisma.Decimal;
  expiresAt: Date;
  createdAt: Date;
}

function applyUpdate(
  row: Record<string, unknown>,
  data: Record<string, unknown>,
) {
  for (const [key, value] of Object.entries(data)) {
    if (
      typeof value === 'object' &&
      value !== null &&
      'increment' in value &&
      typeof value.increment === 'number'
    ) {
      row[key] = Number(row[key] ?? 0) + value.increment;
    } else {
      row[key] = value;
    }
  }
}

function createHarness(
  options: {
    session?: Partial<SessionRow> | null;
    order?: Record<string, unknown>;
    toolsSelected?: boolean;
    createQuote?: () => Promise<unknown>;
    reserve?: () => Promise<unknown>;
    /** No DOCX yet: the order is still before the document step. */
    noDocument?: boolean;
    preview?: () => Promise<unknown>;
  } = {},
) {
  const deadline = futureDeadline();
  const initialSession: SessionRow | null =
    options.session === null
      ? null
      : {
          userId: 'user-id',
          state: 'IDLE',
          orderId: ORDER_ID,
          returnState: null,
          flowData: null,
          screenMessageId: null,
          expiresAt: new Date(Date.now() + 3_600_000),
          version: 1,
          screenRevision: 0,
          ...options.session,
        };
  const state = {
    session: initialSession,
    order: {
      id: ORDER_ID,
      publicId: 'HW-ORDER-1',
      userId: 'user-id',
      status: 'CONFIGURING',
      version: 1,
      tariffVersionId: 'tv-basic',
      mediaTypeId: 'media-a4',
      handwritingProfileId: 'hw-inter' as string | null,
      requestedDeadline: null as Date | null,
      urgency: null as string | null,
      createdAt: new Date('2026-11-15T13:00:00.000Z'),
      ...options.order,
    },
    toolSelections: (options.toolsSelected === false
      ? []
      : [{ category: 'MAIN_TEXT' }]) as { category: string }[],
    quotes: [] as QuoteRow[],
    held: null as null | { id: string; urgency: string; deadline: number },
    reservationsCreated: 0,
  };

  const botSession = {
    findFirst: asyncFn(() =>
      state.session === null ? null : { ...state.session },
    ),
    upsert: asyncFn(
      (args: {
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        if (state.session === null) {
          state.session = {
            returnState: null,
            flowData: null,
            orderId: null,
            screenMessageId: null,
            version: 1,
            screenRevision: 0,
            ...args.create,
          } as unknown as SessionRow;
        } else {
          applyUpdate(
            state.session as unknown as Record<string, unknown>,
            args.update,
          );
        }
        return { ...state.session };
      },
    ),
    updateMany: asyncFn(
      (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const row = state.session as unknown as Record<string, unknown> | null;
        if (row === null) return { count: 0 };
        const matches = Object.entries(args.where).every(
          ([key, value]) =>
            key === 'user' || key === 'userId' || row[key] === value,
        );
        if (!matches) return { count: 0 };
        applyUpdate(row, args.data);
        return { count: 1 };
      },
    ),
    deleteMany: asyncFn(() => {
      state.session = null;
      return { count: 1 };
    }),
  };

  const offeredQuote = (version: number) =>
    [...state.quotes]
      .reverse()
      .find(
        (quote) =>
          quote.status === 'OFFERED' &&
          quote.orderVersion === version &&
          quote.expiresAt.getTime() > Date.now(),
      ) ?? null;

  const prisma = {
    processedTelegramUpdate: {
      create: asyncFn(() => ({})),
      updateMany: asyncFn(() => ({ count: 1 })),
    },
    user: { findUnique: asyncFn(() => ({ id: 'user-id' })) },
    botSession,
    order: {
      findFirst: asyncFn(() => ({
        ...state.order,
        tariffVersion: { displayName: 'Базовый' },
        selectedMediaType: { displayName: 'Листы A4' },
        handwritingProfile:
          state.order.handwritingProfileId === null ? null : { name: 'Inter' },
        invoices: [],
        deliveries: [],
      })),
    },
    priceQuote: {
      findFirst: asyncFn((args: { where: { orderVersion: number } }) =>
        offeredQuote(args.where.orderVersion),
      ),
    },
    documentAnalysis: {
      findFirst: asyncFn(() =>
        options.noDocument === true
          ? null
          : {
              id: 'analysis-1',
              contentSummary: {
                contentCategories: ['MAIN_TEXT'],
                embeddedImages: 0,
              },
              paperSizes: [{ name: 'A4' }],
              warnings: [],
              drawingAssessments: [],
              toolSelections: state.toolSelections,
            },
      ),
    },
    invoice: { findFirst: asyncFn(() => null) },
  };

  const users = {
    upsertTelegramUser: asyncFn(() => ({
      id: 'user-id',
      telegramId: BigInt(TELEGRAM_ID),
      role: UserRole.CLIENT,
      isBlocked: false,
      username: 'client',
    })),
  };
  const logger = { warn: jest.fn(), info: jest.fn() };

  const invalidate = () => {
    for (const quote of state.quotes) {
      if (quote.status === 'OFFERED') quote.status = 'SUPERSEDED';
    }
    state.held = null;
  };
  const orders = {
    findActiveDraft: asyncFn(() =>
      ['CREATED', 'CONFIGURING', 'AWAITING_PAYMENT'].includes(
        state.order.status,
      )
        ? { ...state.order }
        : null,
    ),
    createOrGetDraft: asyncFn(() => ({ ...state.order })),
    getSummary: asyncFn(() => ({
      publicId: state.order.publicId,
      status: state.order.status,
      requestedDeadline: state.order.requestedDeadline,
      urgency: state.order.urgency,
      mediaType: 'SEPARATE_SHEETS',
      mediaTypeId: state.order.mediaTypeId,
      tariffVersionId: state.order.tariffVersionId,
      handwritingProfileId: state.order.handwritingProfileId,
      fileName: options.noDocument === true ? null : 'notes.docx',
      analysisStatus: options.noDocument === true ? null : 'COMPLETED',
      pageCount: 2,
      hasA3: false,
      a3Accepted: false,
    })),
    configure: asyncFn(
      (_user: unknown, _orderId: string, input: Record<string, unknown>) => {
        Object.assign(state.order, input);
        state.order.version += 1;
        invalidate();
        return { ...state.order };
      },
    ),
    supportsCursive: asyncFn(() => false),
    selectHandwriting: asyncFn(
      (_user: unknown, _orderId: string, profileId: string) => {
        state.order.handwritingProfileId = profileId;
        state.order.version += 1;
        invalidate();
      },
    ),
    selectMedia: asyncFn(
      (_user: unknown, _orderId: string, mediaTypeId: string) => {
        state.order.mediaTypeId = mediaTypeId;
        state.order.version += 1;
        invalidate();
      },
    ),
    selectTool: asyncFn(
      (_user: unknown, _orderId: string, input: { category: string }) => {
        state.toolSelections.push({ category: input.category });
        state.order.version += 1;
        invalidate();
      },
    ),
  };

  const catalogQuery = {
    // Free A4 release: STANDARD only, EXPRESS is not published.
    getPricingRulesSnapshot: asyncFn(() => ({
      published: { rules: { urgencyCoefficients: { STANDARD: '1' } } },
    })),
    listPricedMediaTypes: asyncFn(() => [
      {
        id: 'media-a4',
        kind: 'SEPARATE_SHEETS',
        displayName: 'Листы A4',
        priceKgs: '0',
      },
      {
        id: 'media-a5',
        kind: 'CLIENT_NOTEBOOK',
        displayName: 'Тетрадь A5',
        priceKgs: '0',
      },
    ]),
    listPricedHandwritingProfiles: asyncFn(() => [
      {
        id: 'hw-inter',
        ownerId: null,
        name: 'Inter',
        status: 'ACTIVE',
        type: 'PRESET',
        coefficient: '1.1',
      },
    ]),
    listPricedTools: asyncFn(() => [
      { id: 'tool-blue', displayName: 'Синяя ручка', priceKgs: '0' },
    ]),
  };

  const capacity = {
    reserve: asyncFn(
      options.reserve ??
        (() => {
          if (
            state.order.requestedDeadline === null ||
            state.order.urgency === null
          ) {
            throw new ConflictException('ORDER_DEADLINE_REQUIRED');
          }
          if (state.held === null) {
            state.reservationsCreated += 1;
            state.held = {
              id: `reservation-${state.reservationsCreated}`,
              urgency: state.order.urgency,
              deadline: state.order.requestedDeadline.getTime(),
            };
          }
          return {
            estimate: { status: 'FEASIBLE' },
            reservation: state.held,
          };
        }),
    ),
  };

  const pricingApplication = {
    createQuote: asyncFn(
      options.createQuote ??
        (() => {
          const existing = offeredQuote(state.order.version);
          if (existing !== null) return existing;
          const quote: QuoteRow = {
            id: `quote-${state.quotes.length + 1}`,
            orderVersion: state.order.version,
            status: 'OFFERED',
            breakdown: {
              lineItems: [
                {
                  explanation: 'Страницы: 2 × 15 сом',
                  amountAfterKgs: '30.00',
                },
                { explanation: 'Носитель: Листы A4', amountAfterKgs: '0.00' },
                { explanation: 'Шрифт Inter ×1,1', amountAfterKgs: '3.00' },
              ],
            },
            totalKgs: new Prisma.Decimal('33'),
            expiresAt: new Date(Date.now() + 3_600_000),
            createdAt: new Date(),
          };
          state.quotes.push(quote);
          return quote;
        }),
    ),
  };

  const renderFirstPage = asyncFn(options.preview ?? (() => null));

  const service = new BotService(
    prisma as never,
    users as never,
    { canActivate: asyncFn(() => false) } as never,
    logger as never,
    orders as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    catalogQuery as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    pricingApplication as never,
    capacity as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (options.preview === undefined ? undefined : { renderFirstPage }) as never,
  );

  return {
    service,
    renderFirstPage,
    state,
    deadline,
    orders,
    capacity,
    pricingApplication,
    logger,
  };
}

function keyboardText(response: { keyboard?: unknown } | null): string {
  return JSON.stringify(response?.keyboard ?? {});
}

describe('BotService order urgency step', () => {
  const previewOf = (pageFormat: string) => () =>
    Promise.resolve({
      png: Buffer.from('png'),
      handwritingName: 'Inter',
      defaultHandwriting: false,
      pageFormat,
      pageCount: 3,
      notes: [],
    });

  it('asks for the font after the media and before the DOCX', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_MEDIA' },
      order: { mediaTypeId: null, handwritingProfileId: null },
      toolsSelected: false,
      noDocument: true,
      preview: previewOf('A5, в клетку'),
    });

    const font = await harness.service.process(
      callback('order:media:media-a5'),
    );
    expect(font?.text).toContain('передать носитель');
    expect(font?.text).toContain('выбор шрифта');
    expect(harness.state.session?.state).toBe('AWAITING_HANDWRITING');

    const document = await harness.service.process(
      callback('order:h:hw-inter'),
    );
    expect(document?.text).toContain('Оформление · документ');
    expect(document?.photo).toBeUndefined();
    expect(harness.renderFirstPage).not.toHaveBeenCalled();
    expect(harness.state.session?.state).toBe('AWAITING_DOCUMENT');

    // back from the document: another font can be chosen
    const back = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_CHANGE_HANDWRITING),
    );
    expect(back?.text).toContain('выбор шрифта');
  });

  it('sends the preview again when the font or the media of an analysed DOCX changes', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_TOOL' },
      toolsSelected: false,
      preview: previewOf('A5, в клетку'),
    });

    await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_CHANGE_HANDWRITING),
    );
    const font = await harness.service.process(callback('order:h:hw-inter'));
    expect(font?.photo?.caption).toContain('Почерк: Inter.');
    expect(font?.photo?.caption).toContain('Формат: A5, в клетку.');
    expect(font?.presentation).toBe('new-screen');
    expect(font?.text).toContain('Анализ документа');
    expect(font?.text).toContain('инструменты 1/1');
    expect(keyboardText(font)).toContain(`order:preview:${ORDER_ID}`);
    expect(keyboardText(font)).toContain(
      BOT_CALLBACKS.ORDER_CHANGE_HANDWRITING,
    );

    await harness.service.process(callback(BOT_CALLBACKS.ORDER_BACK_MEDIA));
    const media = await harness.service.process(
      callback('order:media:media-a5'),
    );
    expect(media?.photo).toBeDefined();
    expect(harness.renderFirstPage).toHaveBeenCalledTimes(2);
  });

  it('goes on without a picture when the preview cannot be drawn', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_HANDWRITING' },
      toolsSelected: false,
      preview: () => Promise.resolve(null),
    });
    const response = await harness.service.process(
      callback('order:h:hw-inter'),
    );
    expect(response?.photo).toBeUndefined();
    expect(response?.text).toContain('инструменты 1/1');
  });

  it('goes DOCX → font → tools → deadline → standard urgency → quote', async () => {
    const harness = createHarness({
      session: {
        state: 'AWAITING_HANDWRITING',
        flowData: {
          analysisId: 'analysis-1',
          categories: ['MAIN_TEXT'],
          categoryIndex: 0,
        },
      },
      order: { handwritingProfileId: null },
      toolsSelected: false,
    });

    const font = await harness.service.process(callback('order:h:hw-inter'));
    expect(font?.text).toContain('инструменты 1/1');

    const tools = await harness.service.process(
      callback('order:tool:tool-blue'),
    );
    expect(tools?.text).toContain('желаемый срок');
    expect(harness.state.session?.state).toBe('AWAITING_DEADLINE');

    const urgency = await harness.service.process(text(harness.deadline.input));
    expect(urgency?.text).toContain('Оформление · срочность');
    expect(urgency?.text).toContain('Express пока не опубликован');
    expect(harness.state.order.requestedDeadline).toEqual(
      harness.deadline.date,
    );

    const quote = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD),
    );

    expect(quote?.text).toContain('🧾 Твой заказ');
    expect(quote?.text).toContain('Итого: 33 сом');
    expect(keyboardText(quote)).toContain('✅ Подтвердить заказ');
    expect(harness.state.session?.state).toBe('AWAITING_QUOTE_CONFIRMATION');
    expect(harness.state.order.urgency).toBe('STANDARD');
  });

  it('prices from an urgency screen whose message id was never recorded', async () => {
    const harness = createHarness({
      session: {
        state: 'AWAITING_URGENCY',
        screenMessageId: 10,
        flowData: { analysisId: 'analysis-1', categories: ['MAIN_TEXT'] },
      },
      order: { requestedDeadline: futureDeadline().date },
    });

    // Message 20 is the urgency screen; the session still points at 10
    // because rememberReservedScreen lost the race.
    const response = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD, 20),
    );

    expect(response?.text).toContain('🧾 Твой заказ');
    expect(response?.text).not.toContain('инструменты');
    expect(response).toMatchObject({
      presentation: 'new-screen',
      deactivateSource: true,
    });
    expect(harness.capacity.reserve).toHaveBeenCalledTimes(1);
    expect(harness.state.session?.state).toBe('AWAITING_QUOTE_CONFIRMATION');
  });

  it('does not reset progress to tools when a stale urgency choice is outdated', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_QUOTE_CONFIRMATION', screenMessageId: 10 },
      order: { requestedDeadline: futureDeadline().date, urgency: 'STANDARD' },
    });

    // EXPRESS on an old screen while STANDARD is stored: rejected, but the
    // resolver continues from DB facts (quote), not from the tool step.
    const response = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_EXPRESS, 20),
    );

    expect(harness.orders.configure).not.toHaveBeenCalled();
    expect(response?.text).toContain('🧾 Твой заказ');
    expect(response?.text).not.toContain('инструменты');
  });

  it('continues pricing when the session drifted away from AWAITING_URGENCY', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_TOOL', flowData: {} },
      order: { requestedDeadline: futureDeadline().date },
    });

    const response = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD),
    );

    expect(harness.orders.configure).toHaveBeenCalledWith(
      expect.anything(),
      ORDER_ID,
      { urgency: 'STANDARD' },
      expect.any(String),
    );
    expect(response?.text).toContain('🧾 Твой заказ');
    expect(response?.callbackAnswer).not.toBe(
      'Действие не поддерживается. Используйте /help.',
    );
  });

  it('recovers an expired session from the active draft', async () => {
    const harness = createHarness({
      session: null,
      order: { requestedDeadline: futureDeadline().date },
    });

    const response = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD),
    );

    expect(response?.text).toContain('🧾 Твой заказ');
  });

  it('does not create a second reservation or quote when urgency is pressed twice', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_URGENCY' },
      order: { requestedDeadline: futureDeadline().date },
    });

    await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD),
    );
    const again = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD),
    );

    expect(again?.text).toContain('🧾 Твой заказ');
    expect(harness.orders.configure).toHaveBeenCalledTimes(1);
    expect(harness.state.reservationsCreated).toBe(1);
    expect(harness.state.quotes).toHaveLength(1);
  });

  it('shows a screen with a request code when pricing throws an unknown error', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_URGENCY' },
      order: { requestedDeadline: futureDeadline().date },
      createQuote: () =>
        Promise.reject(new TypeError('Cannot read properties of undefined')),
    });

    const response = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD),
    );

    expect(response?.text).toContain('⚠️ Не удалось выполнить действие');
    expect(response?.text).toMatch(
      /Код обращения: <code>HW-[0-9A-Z]{1,6}<\/code>/u,
    );
    expect(keyboardText(response)).toContain('🔄 Повторить');
    expect(keyboardText(response)).toContain(
      BOT_CALLBACKS.ORDER_URGENCY_STANDARD,
    );
    expect(keyboardText(response)).toContain(`order:v:${ORDER_ID}`);
    expect(keyboardText(response)).toContain(BOT_CALLBACKS.SUPPORT);
    expect(response?.presentation).toBe('new-screen');
    expect(harness.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: 'BOT_PROCESSING_FAILED',
        errorClass: 'TypeError',
        errorMessage: 'Cannot read properties of undefined',
      }),
      'Telegram update processing failed',
    );
  });

  it.each([
    [
      'ORDER_DEADLINE_REQUIRED',
      'Не выбран срок',
      BOT_CALLBACKS.ORDER_BACK_DEADLINE,
    ],
    [
      'CAPACITY_RESERVATION_EXPIRED',
      'Срок нужно перепроверить',
      BOT_CALLBACKS.ORDER_CALCULATE,
    ],
    [
      'PRICING_UNAVAILABLE',
      'Расчёт временно недоступен',
      BOT_CALLBACKS.SUPPORT,
    ],
    [
      'EXPRESS_PRICING_UNAVAILABLE',
      'Express недоступен',
      BOT_CALLBACKS.ORDER_URGENCY_STANDARD,
    ],
    [
      'DRAWING_ASSESSMENT_INCOMPLETE',
      'Ждём оценку рисунков',
      BOT_CALLBACKS.ORDER_STATUS,
    ],
    [
      'ORDER_TARIFF_UNAVAILABLE',
      'Тариф больше недоступен',
      BOT_CALLBACKS.ORDER_CHANGE_TARIFF,
    ],
    [
      'ORDER_MEDIA_UNAVAILABLE',
      'Носитель больше недоступен',
      BOT_CALLBACKS.ORDER_BACK_MEDIA,
    ],
    [
      'ORDER_HANDWRITING_UNAVAILABLE',
      'Шрифт больше недоступен',
      BOT_CALLBACKS.ORDER_CHANGE_HANDWRITING,
    ],
    ['ORDER_CHANGED', 'Заказ изменился', BOT_CALLBACKS.ORDER_STATUS],
  ])(
    'maps %s from createQuote to a concrete reason and action',
    async (code, title, action) => {
      const harness = createHarness({
        session: { state: 'AWAITING_URGENCY' },
        order: { requestedDeadline: futureDeadline().date },
        createQuote: () => Promise.reject(new ConflictException(code)),
      });

      const response = await harness.service.process(
        callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD),
      );

      expect(response?.text).toContain(title);
      expect(response?.text).not.toContain('Состояние изменилось');
      expect(keyboardText(response)).toContain(`"callback_data":"${action}"`);
    },
  );

  it('maps a capacity conflict from reserve() to a deadline action', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_URGENCY' },
      order: { requestedDeadline: futureDeadline().date },
      reserve: () =>
        Promise.reject(new ConflictException('CAPACITY_ESTIMATE_INCOMPLETE')),
    });

    const response = await harness.service.process(
      callback(BOT_CALLBACKS.ORDER_URGENCY_STANDARD),
    );

    expect(response?.text).toContain('Срок нужно перепроверить');
    expect(keyboardText(response)).toContain(BOT_CALLBACKS.ORDER_CALCULATE);
  });

  it('continueOrder goes straight to pricing when every parameter is set', async () => {
    const harness = createHarness({
      session: { state: 'IDLE', orderId: null },
      order: { requestedDeadline: futureDeadline().date, urgency: 'STANDARD' },
    });

    const response = await harness.service.process(
      callback(`order:continue:${ORDER_ID}`),
    );

    expect(response?.text).toContain('🧾 Твой заказ');
    expect(harness.pricingApplication.createQuote).toHaveBeenCalledTimes(1);
    expect(harness.state.session?.state).toBe('AWAITING_QUOTE_CONFIRMATION');
  });

  it('continueOrder shows the offered quote without recreating it', async () => {
    const harness = createHarness({
      session: { state: 'IDLE', orderId: null },
      order: { requestedDeadline: futureDeadline().date, urgency: 'STANDARD' },
    });
    harness.state.quotes.push({
      id: 'quote-existing',
      orderVersion: 1,
      status: 'OFFERED',
      breakdown: { lineItems: [] },
      totalKgs: new Prisma.Decimal('41.5'),
      expiresAt: new Date(Date.now() + 1_800_000),
      createdAt: new Date(),
    });

    const response = await harness.service.process(
      callback(`order:continue:${ORDER_ID}`),
    );

    expect(response?.text).toContain('Итого: 41,50 сом');
    expect(harness.pricingApplication.createQuote).not.toHaveBeenCalled();
    expect(harness.capacity.reserve).not.toHaveBeenCalled();
    expect(harness.state.session?.state).toBe('AWAITING_QUOTE_CONFIRMATION');
  });

  it('keeps the reserved screen id after setSession of the same update', async () => {
    const harness = createHarness({ session: { state: 'AWAITING_DEADLINE' } });
    const telegramId = BigInt(TELEGRAM_ID);
    const internals = harness.service as unknown as {
      setSession(
        userId: string,
        state: string,
        orderId?: string,
      ): Promise<void>;
    };

    const revision = await harness.service.reserveScreen(telegramId);
    await internals.setSession('user-id', 'AWAITING_URGENCY', ORDER_ID);

    await expect(
      harness.service.rememberReservedScreen(telegramId, 55, revision ?? -1),
    ).resolves.toBe(true);
    expect(harness.state.session?.screenMessageId).toBe(55);

    // A newer screen still wins over an older delayed delivery.
    const older = await harness.service.reserveScreen(telegramId);
    const newer = await harness.service.reserveScreen(telegramId);
    await expect(
      harness.service.rememberReservedScreen(telegramId, 60, older ?? -1),
    ).resolves.toBe(false);
    await expect(
      harness.service.rememberReservedScreen(telegramId, 61, newer ?? -1),
    ).resolves.toBe(true);
    expect(harness.state.session?.screenMessageId).toBe(61);
  });

  it('order card offers "Рассчитать стоимость" when every parameter is set', async () => {
    const harness = createHarness({
      order: { requestedDeadline: futureDeadline().date, urgency: 'STANDARD' },
    });

    const response = await harness.service.process(
      callback(`order:v:${ORDER_ID}`),
    );

    expect(response?.text).toContain('Следующий шаг: рассчитать стоимость');
    expect(response?.text).toContain('Сумма: ещё не рассчитана');
    expect(keyboardText(response)).toContain('🧾 Рассчитать стоимость');
    expect(keyboardText(response)).toContain(`order:continue:${ORDER_ID}`);
  });

  it('order card shows the offered quote and its validity', async () => {
    const harness = createHarness({
      order: { requestedDeadline: futureDeadline().date, urgency: 'STANDARD' },
    });
    harness.state.quotes.push({
      id: 'quote-existing',
      orderVersion: 1,
      status: 'OFFERED',
      breakdown: { lineItems: [] },
      totalKgs: new Prisma.Decimal('33'),
      expiresAt: new Date(Date.now() + 1_800_000),
      createdAt: new Date(),
    });

    const response = await harness.service.process(
      callback(`order:v:${ORDER_ID}`),
    );

    expect(response?.text).toContain('Следующий шаг: подтвердить расчёт');
    expect(response?.text).toContain('Сумма: 33 сом (расчёт действует до');
    expect(keyboardText(response)).toContain('🧾 Открыть расчёт');
  });

  it('order card reports a manual capacity review', async () => {
    const harness = createHarness({
      session: { state: 'AWAITING_CAPACITY_REVIEW' },
      order: { requestedDeadline: futureDeadline().date, urgency: 'STANDARD' },
    });

    const response = await harness.service.process(
      callback(`order:v:${ORDER_ID}`),
    );

    expect(response?.text).toContain('срок на ручной проверке администратором');
  });
});
