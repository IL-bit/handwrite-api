import type {
  BotInlineButton,
  BotInlineKeyboard,
} from './keyboards/main-menu.keyboard.js';
import { BOT_CALLBACKS } from './bot.constants.js';
import { Prisma } from '../../generated/prisma/client.js';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function copyButton(label: string, value: string): BotInlineButton {
  if (value.length < 1 || value.length > 256) {
    throw new RangeError('Copy text must contain 1-256 characters');
  }
  return { text: label, copy_text: { text: value } };
}

export function navigationKeyboard(
  rows: BotInlineButton[][] = [],
  back?: string,
): BotInlineKeyboard {
  return {
    inline_keyboard: [
      ...rows,
      [
        ...(back === undefined
          ? []
          : [{ text: '⬅️ Назад', callback_data: back } as const]),
        { text: '🏠 Главное меню', callback_data: BOT_CALLBACKS.HOME },
      ],
    ],
  };
}

export function formatKgs(value: { toString(): string } | string): string {
  const amount = new Prisma.Decimal(value.toString()).toFixed(2);
  return `${amount.endsWith('.00') ? amount.slice(0, -3) : amount.replace('.', ',')} сом`;
}

/** "Включены первые 5 графических объектов" with the correct Russian case. */
export function formatIncludedDrawings(count: number): string {
  if (count === 1) return 'Включён первый графический объект';
  const form = new Intl.PluralRules('ru-RU').select(count);
  const noun =
    form === 'one'
      ? 'графический объект'
      : form === 'few'
        ? 'графических объекта'
        : 'графических объектов';
  return `Включены первые ${count} ${noun}`;
}

export function formatBishkekDate(value: Date): string {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Asia/Bishkek',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(value);
}
