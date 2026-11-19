import { escapeHtml } from './telegram-ui.js';

/** Orders on one page of the administrator list. */
export const ADMIN_ORDERS_PAGE_SIZE = 8;

/** What an administrator may type to find orders. */
export interface AdminOrderQuery {
  /** Full order public ID (UUID). */
  publicId?: string;
  /** Start of an order public ID, as shown shortened in lists. */
  publicIdPrefix?: string;
  /** Internal ID: order or client account (cuid). */
  internalId?: string;
  /** Client Telegram ID. */
  telegramId?: bigint;
  /** Client Telegram username, without «@». */
  username?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * Reads the search text: an order ID (whole or its first characters, with
 * or without «#»), a client Telegram ID, @username or account ID.
 */
export function parseAdminOrderQuery(text: string): AdminOrderQuery | null {
  const value = text.trim().replace(/^#/u, '').toLowerCase();
  if (value.length === 0 || value.length > 64) return null;
  if (UUID.test(value)) return { publicId: value };
  const query: AdminOrderQuery = {};
  if (value.startsWith('@')) {
    const username = value.slice(1);
    return /^[a-z0-9_]{3,32}$/u.test(username) ? { username } : null;
  }
  if (/^\d{4,20}$/u.test(value)) query.telegramId = BigInt(value);
  if (/^[0-9a-f-]{4,35}$/u.test(value)) query.publicIdPrefix = value;
  if (/^[a-z0-9]{20,40}$/u.test(value)) query.internalId = value;
  if (/^[a-z0-9_]{5,32}$/u.test(value)) query.username = value;
  return Object.keys(query).length === 0 ? null : query;
}

export interface AdminOrderClient {
  id: string;
  telegramId: bigint;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
}

/** «Имя Фамилия · @ник» with a Telegram mention link, or the Telegram ID. */
export function clientLabel(client: AdminOrderClient): string {
  const name = [client.firstName, client.lastName]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(' ');
  const mention = `<a href="tg://user?id=${client.telegramId.toString()}">${escapeHtml(
    name.length > 0 ? name : `id ${client.telegramId.toString()}`,
  )}</a>`;
  return client.username === null
    ? mention
    : `${mention} · @${escapeHtml(client.username)}`;
}

/** Short label of a client for a button: @ник, or the name, or Telegram ID. */
export function clientShort(client: AdminOrderClient): string {
  if (client.username !== null) return `@${client.username}`;
  const name = [client.firstName, client.lastName]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(' ');
  return name.length > 0 ? name : client.telegramId.toString();
}

export function formatAdminDate(date: Date): string {
  return date.toLocaleString('ru-RU', {
    timeZone: 'Asia/Bishkek',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ADMIN_ORDER_SEARCH_HINT =
  '🔎 Чтобы найти заказ, отправьте сообщением ID заказа (целиком или первые символы), Telegram ID клиента, его @ник или ID аккаунта.';

export const ADMIN_INVOICE_STATUS: Record<string, string> = {
  DRAFT: 'черновик',
  ISSUED: 'ждёт оплату',
  PAID: 'оплачен',
  EXPIRED: 'истёк',
  CANCELLED: 'отменён',
};

export const ADMIN_PRODUCTION_STATUS: Record<string, string> = {
  QUEUED: 'в очереди',
  COMPILING: 'компиляция',
  READY_TO_PRINT: 'готово к печати',
  PRINTING: 'печатается',
  FINISHED: 'напечатано',
  FAILED: 'ошибка',
  CANCELLED: 'отменено',
};

export const ADMIN_DELIVERY_STATUS: Record<string, string> = {
  SCHEDULING: 'согласуем встречу',
  SCHEDULED: 'встреча назначена',
  HANDED_OVER: 'передано',
  CONFIRMED: 'подтверждено',
  CANCELLED: 'отменено',
};
