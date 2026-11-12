import { UserRole } from '../../../generated/prisma/enums.js';
import { BOT_CALLBACKS } from '../bot.constants.js';

export interface BotInlineKeyboard {
  inline_keyboard: BotInlineButton[][];
}

export type BotInlineButton =
  | { text: string; callback_data: string }
  | { text: string; copy_text: { text: string } };

export function createMainMenu(role: UserRole): BotInlineKeyboard {
  const keyboard: BotInlineKeyboard['inline_keyboard'] = [
    [
      {
        text: '📝 Оформить заказ',
        callback_data: BOT_CALLBACKS.NEW_ORDER,
      },
    ],
    [{ text: '📦 Мои заказы', callback_data: BOT_CALLBACKS.MY_ORDERS }],
    [
      {
        text: '✍️ Мои почерки',
        callback_data: BOT_CALLBACKS.MY_HANDWRITINGS,
      },
      { text: '💳 Тарифы', callback_data: BOT_CALLBACKS.PRICING },
    ],
    [
      { text: '📖 Как это работает', callback_data: BOT_CALLBACKS.HELP },
      { text: '💬 FAQ', callback_data: BOT_CALLBACKS.FAQ },
    ],
    [{ text: '📞 Поддержка', callback_data: BOT_CALLBACKS.SUPPORT }],
  ];

  if (role === UserRole.ADMIN) {
    keyboard.push([
      { text: '⚙️ Администрирование', callback_data: BOT_CALLBACKS.ADMIN_OPEN },
    ]);
  }

  return { inline_keyboard: keyboard };
}
