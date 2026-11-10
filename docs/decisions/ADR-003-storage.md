# ADR-003: S3-compatible object storage

- Статус: принято для интерфейса; конкретный провайдер не выбран
- Дата: 2026-11-08

## Решение

Хранить DOCX и будущие бинарные артефакты в приватном S3-compatible object storage. На этапе 3 реализован AWS SDK compatible adapter без AWS-типов в бизнес-коде. Локальный диск используется только для временной обработки, memory adapter — только для dev/test.

## Причины

Файловая система deployment может быть ephemeral. Object storage даёт долговечность, streaming, metadata и временные signed URLs.

## Последствия

Нужны provider credentials, lifecycle/retention политика, retry и cleanup reconciliation. Выбор конкретного провайдера остаётся открытым.
