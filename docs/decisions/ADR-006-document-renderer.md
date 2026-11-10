# ADR-006: LibreOffice document renderer

- Статус: принято условно, Railway spike ожидается
- Дата: 2026-11-09

## Решение

Получать page count преобразованием DOCX в PDF через отдельный LibreOffice headless adapter и подсчётом страниц проверенного PDF. Структурный OOXML analyzer не используется как источник количества страниц.

Каждый job работает в отдельном случайном temp directory. Аргументы передаются без shell, процесс ограничен timeout, PDF — 100 MB, временные файлы удаляются в `finally`. При отсутствии LibreOffice analysis завершается кодом `RENDERER_UNAVAILABLE`; эвристическое значение не сохраняется.

## Последствия

Нужно зафиксировать Railway runtime image, версию LibreOffice и набор шрифтов, затем создать golden fixtures с ожидаемым page count. До этого production readiness этапа 3 не подтверждена.
