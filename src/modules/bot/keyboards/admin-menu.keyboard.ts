import { BOT_CALLBACKS } from '../bot.constants.js';
import type { BotInlineKeyboard } from './main-menu.keyboard.js';

export function createAdminMenu(): BotInlineKeyboard {
  return {
    inline_keyboard: [
      [{ text: 'Будущие разделы', callback_data: 'admin:unavailable' }],
      [{ text: 'Главное меню', callback_data: BOT_CALLBACKS.ADMIN_BACK }],
    ],
  };
}
