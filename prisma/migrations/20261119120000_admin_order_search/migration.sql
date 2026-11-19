-- The administrator types an order ID, a client Telegram ID or @username
-- on the «Заказы» screen.
ALTER TYPE "BotSessionState" ADD VALUE IF NOT EXISTS 'ADMIN_AWAITING_ORDER_SEARCH';
