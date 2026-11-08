# ADR-002: PostgreSQL и Prisma

- Статус: предложено
- Дата: 2026-11-08

## Решение

Использовать PostgreSQL как единственный transactional database и Prisma как ORM. Схема меняется только миграциями. Денежные суммы хранятся точно, финансовые snapshots — неизменяемо.

## Причины

Реляционные ограничения, транзакции и locking нужны для атомарного платежа, очереди и jobs. Prisma соответствует выбранному TypeScript/NestJS стеку и не требует дополнительного repository abstraction для простых операций.

## Последствия

Некоторые check constraints, partial indexes и `SKIP LOCKED` потребуют SQL в миграциях/узком data-access коде. Бинарные файлы в БД не хранятся.
