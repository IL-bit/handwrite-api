import { UserRole } from '../../../generated/prisma/enums.js';
import { BOT_CALLBACKS } from '../bot.constants.js';

export interface BotInlineKeyboard {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
}

export function createMainMenu(role: UserRole): BotInlineKeyboard {
  const keyboard: BotInlineKeyboard['inline_keyboard'] = [
    [
      { text: 'Услуги', callback_data: BOT_CALLBACKS.SERVICES },
      { text: 'Тарифы', callback_data: BOT_CALLBACKS.PRICING },
    ],
    [{ text: 'Новый заказ', callback_data: BOT_CALLBACKS.NEW_ORDER }],
    [{ text: 'Помощь', callback_data: BOT_CALLBACKS.HELP }],
  ];

  if (role === UserRole.ADMIN) {
    keyboard.push([
      { text: 'Администрирование', callback_data: BOT_CALLBACKS.ADMIN_OPEN },
    ]);
  }

  return { inline_keyboard: keyboard };
}
