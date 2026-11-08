# ADR-003: S3-compatible object storage

- Статус: предложено, провайдер не выбран
- Дата: 2026-11-08

## Решение

Хранить DOCX, PDF, SVG, NC и ZIP в приватном S3-compatible object storage. Локальный диск Railway используется только для временной обработки.

## Причины

Файловая система deployment может быть ephemeral. Object storage даёт долговечность, streaming, metadata и временные signed URLs.

## Последствия

Нужны provider credentials, lifecycle/retention политика, retry и cleanup reconciliation. Выбор конкретного провайдера остаётся открытым.
