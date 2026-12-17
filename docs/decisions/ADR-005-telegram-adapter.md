# ADR-005: прямой Telegraf-адаптер

- Статус: принято
- Дата: 2026-11-09

## Контекст

Backend использует NestJS 12 и TypeScript 6. На момент реализации `nestjs-telegraf` 2.9.1 объявляет peer dependencies только для NestJS 10/11 и TypeScript 4/5. Установка с неподдерживаемыми peer versions создала бы непроверенную комбинацию framework runtime.

## Решение

Использовать `telegraf` 4.16.3 напрямую через один Nest provider `TelegramTransport`. Telegram transport отвечает только за polling/webhook lifecycle и доставку ответов. Разбор update, идемпотентность, пользователь и авторизация остаются в Nest services.

## Последствия

- Нет зависимости от decorator/scene abstraction и нет in-memory session storage.
- Polling корректно останавливается через Nest lifecycle.
- Webhook принимается существующим HTTP server и защищён secret header; приложение вызывает `setWebhook` при старте (изменено 2026-12-17; раньше это был отдельный deployment step).
- Совместимость `nestjs-telegraf` можно пересмотреть после официальной поддержки NestJS 12 и TypeScript 6, только если интеграция реально упростит код.
