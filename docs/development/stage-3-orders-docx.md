# Этап 3 — OrdersModule и безопасная обработка DOCX

## Роль

Ты работаешь как Senior/Staff Backend Engineer. Реализуй создание и настройку черновика заказа, безопасный приём одного DOCX-файла, хранение файла и воспроизводимый анализ документа.

Не начинай PricingModule, счета, платежи, производственную очередь, преобразование текста в рукописные траектории, генерацию SVG/NC/G-code и интеграцию с плоттером.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- `docs/architecture/overview.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/storage.md`;
- `docs/architecture/compiler.md`;
- `docs/business/order-lifecycle.md`;
- `docs/development/stage-1-foundation.md`;
- `docs/development/stage-2-users-telegram.md`;
- фактический код, migrations и тесты этапов 1–2;
- текущее состояние Git и незакоммиченные изменения.

Не начинай этап 3, пока обязательные проверки этапов 1–2 не завершены. Сохраняй существующие архитектурные границы и пользовательские изменения.

## Цель

После этапа клиент через Telegram должен иметь возможность:

1. Создать один черновик заказа.
2. Указать желаемый срок, обычную или срочную обработку и вид носителя.
3. Загрузить один DOCX.
4. Получить безопасный результат анализа: количество страниц, размеры листов, найденные изображения и категории форматирования.
5. Подтвердить риск A3, если он обнаружен.
6. Заменить DOCX до выставления счёта.
7. Отменить черновик.

Результат этапа — проверенный snapshot документа, готовый для будущего расчёта цены. Цена и счёт не создаются.

## Границы этапа

### Входит

- `OrdersModule`;
- `DocumentProcessingModule`;
- `StorageModule` с одним production adapter и тестовым fake;
- Telegram-сценарий создания черновика;
- безопасная загрузка DOCX из Telegram;
- анализ структуры OOXML;
- достоверный подсчёт страниц через renderer;
- версия результата анализа;
- явное подтверждение риска A3;
- история значимых изменений заказа;
- очистка заменённых и отменённых временных файлов;
- unit, integration и e2e тесты.

### Не входит

- окончательная классификация сложности рисунков;
- стоимость и скидки;
- выбор конкретных ручек по категориям;
- пользовательский почерк;
- invoice/payment;
- архив заказа;
- полноценная производственная очередь;
- текст-в-вектор, toolpath и G-code;
- поддержка PDF, DOC, ODT или изображений как исходного документа;
- несколько исходных документов в одном заказе;
- OCR;
- антивирусный cloud service без отдельного решения владельца.

## Решения владельца до реализации

Не зашивай неизвестные значения. До этапа желательно подтвердить:

1. Максимальный размер DOCX. Рекомендуемый стартовый предел — выбрать после проверки Telegram Bot API, Railway memory/disk и реальных документов.
2. Object storage provider, bucket, регион хранения и допустимая стоимость.
3. Что означает «страница» для цены: страница результата утверждённого renderer рекомендуется как источник истины.
4. Поддерживаемые размеры бумаги и ориентации на первом этапе.
5. Нужен ли admin approval для A3 дополнительно к согласию клиента.
6. Срок хранения отменённого/заменённого DOCX и неанализируемого файла.
7. Какие шрифты должны присутствовать в renderer environment.
8. Нужно ли показывать клиенту PDF/изображения preview уже на этом этапе.

Если storage provider ещё не выбран, не подменяй production storage локальным диском Railway. Реализуй контракт и тестовый fake, а production deployment считай заблокированным.

## Архитектурные границы

```text
BotModule
  -> OrdersApplicationService
       -> OrdersModule / Prisma
       -> DocumentProcessingModule
            -> StorageModule
            -> DOCX parser
            -> Renderer adapter
       -> durable jobs
```

- `BotModule` управляет сообщениями и кнопками, но не выполняет Prisma/storage/LibreOffice операции.
- `OrdersModule` владеет заказом, допустимыми переходами и проверкой владельца.
- `DocumentProcessingModule` владеет проверкой файла и анализом документа.
- `StorageModule` ничего не знает о статусах заказа и сроках хранения.
- Renderer — заменяемый инфраструктурный adapter, а не часть бизнес-логики заказа.
- Нельзя импортировать внутренний Prisma-код другого модуля.

Не создавай интерфейс для каждого класса. Интерфейс нужен для object storage и внешнего renderer, потому что они действительно заменяемые.

## Предлагаемая структура

Создавай только используемые файлы:

```text
src/modules/
  orders/
    orders.module.ts
    orders.service.ts
    orders.types.ts
    order-state.ts
    dto/
    orders.service.spec.ts

  document-processing/
    document-processing.module.ts
    document-processing.service.ts
    docx-validator.service.ts
    docx-analyzer.service.ts
    renderer/
      document-renderer.port.ts
      libreoffice-document-renderer.ts
    document-processing.service.spec.ts

  storage/
    storage.module.ts
    storage.port.ts
    object-storage.service.ts
    adapters/
      s3-storage.adapter.ts

test/fixtures/docx/
```

Названия можно упростить, если классы получаются пустыми. Не создавай отдельный parser/validator/service, если обязанности умещаются в одном читаемом компоненте и не требуют независимого тестирования.

## 1. Жизненный цикл черновика

На этом этапе используются состояния:

```text
CREATED -> CONFIGURING
CONFIGURING -> CONFIGURING      # изменение настроек или замена файла
CREATED | CONFIGURING -> CANCELLED
```

`AWAITING_PAYMENT` запрещён до этапа Invoice/Pricing.

Требования:

- одновременно у клиента может быть только один активный черновик, если владелец не утвердит другое правило;
- повторная команда «Новый заказ» возвращает существующий черновик или явно предлагает его отменить;
- любое изменение проверяет `order.userId` на backend;
- нельзя менять `CANCELLED`, `EXPIRED` или будущий оплаченный заказ;
- переход выполняется транзакционно вместе с `OrderEvent`;
- повторный Telegram update не создаёт второй заказ и второй event;
- клиент видит только `publicId`, внутренний database ID не показывается.

## 2. Prisma-модели

Добавь только поля, необходимые этому этапу. Не переносить весь schema sketch заранее.

### `Order`

```text
id
publicId: unique, непредсказуемый
userId: FK User
status: CREATED | CONFIGURING | CANCELLED
requestedDeadline: nullable
urgency: STANDARD | EXPRESS, nullable до выбора
mediaType: SEPARATE_SHEETS | CLIENT_NOTEBOOK, nullable
a3RiskAcceptedAt: nullable
a3RiskAcceptedAnalysisId: nullable
version: optimistic concurrency
createdAt
updatedAt
cancelledAt: nullable
```

### `OrderFile`

```text
id
orderId: FK Order
type: SOURCE_DOCX
originalName
declaredMimeType
detectedMimeType
sizeBytes
sha256
storageKey: unique
status: PENDING | READY | QUARANTINED | REJECTED | DELETED | DELETE_FAILED
isCurrent
deleteAfter: nullable
createdAt
deletedAt: nullable
```

Один заказ может иметь историю заменённых файлов, но только один текущий `SOURCE_DOCX`. Обеспечь это транзакцией и, если возможно, partial unique index через SQL migration.

### `DocumentAnalysis`

```text
id
orderId: FK Order
orderFileId: FK OrderFile
version
analyzerVersion
rendererName
rendererVersion
status: PENDING | PROCESSING | COMPLETED | FAILED
pageCount: nullable
paperSizes: JSON
contentSummary: JSON
warnings: JSON
failureCode: nullable
startedAt: nullable
completedAt: nullable
createdAt
```

Unique `(orderFileId, version)`. Полный разобранный DOCX и binary preview в PostgreSQL не хранить.

### `OrderEvent`

Если модель ещё не создана, добавь минимальный append-only audit:

```text
id
orderId
type
actorKind: USER | ADMIN | SYSTEM
actorUserId: nullable
idempotencyKey: nullable, unique
metadata: JSON с безопасным allowlist
createdAt
```

Не хранить текст документа, полный Telegram update, object storage credentials и signed URLs.

## 3. Создание заказа в Telegram

Добавь клиентский сценарий:

1. «Новый заказ».
2. Выбор желаемой даты и времени.
3. Выбор `STANDARD` или `EXPRESS` без расчёта доплаты.
4. Выбор носителя.
5. Запрос одного DOCX.
6. Состояние «анализируется».
7. Показ результата анализа или безопасной ошибки.
8. Подтверждение A3 при необходимости.
9. Экран сводки без цены и кнопки оплаты.

Правила:

- не обещать желаемый срок;
- для express явно сообщить, что возможность и доплата будут рассчитаны позже;
- дата должна быть в будущем и обрабатываться с timezone `Asia/Bishkek` только на UI-границе, в БД сохранять UTC;
- callback не содержит дату, filename или произвольные пользовательские данные целиком;
- `/cancel` в явном сценарии запрашивает подтверждение перед отменой черновика, если файл уже загружен;
- restart приложения не должен терять этап диалога; состояние хранится в PostgreSQL только с необходимыми полями.

Если на этапе 2 `BotSession` не был нужен, теперь допустимо добавить его с optimistic version и TTL. Не хранить весь заказ в session JSON: source of truth — таблицы заказа.

## 4. Получение файла из Telegram

До скачивания:

- убедиться, что message содержит `document`, а не photo/video/archive;
- проверить `file_name`, заявленный MIME и `file_size` как недоверенные metadata;
- разрешить только `.docx` без учёта регистра;
- отклонить файл выше лимита до запроса Telegram download URL;
- не логировать Telegram file path/token;
- не строить storage key из исходного имени.

При скачивании:

- использовать streaming с жёсткими timeout и максимальным количеством байт;
- не загружать весь файл в память без необходимости;
- URL Telegram с bot token не сохранять и не логировать;
- считать SHA-256 во время stream;
- при разрыве удалить/пометить незавершённый object;
- ограничить параллельные загрузки на пользователя;
- повторный update не должен загружать второй объект.

## 5. Валидация DOCX

Проверки выполняются независимо от расширения и заявленного MIME:

1. Размер больше нуля и не превышает лимит.
2. ZIP signature корректна.
3. Архив открывается без ошибки.
4. Есть `[Content_Types].xml`, `_rels/.rels` и `word/document.xml`.
5. Content types соответствуют OOXML document.
6. Нет path traversal (`../`, absolute paths, drive prefixes, смешанные separators).
7. Ограничены число entries, общий uncompressed size и compression ratio для защиты от zip bomb.
8. XML parsing запрещает external entities/DTD и сетевой доступ.
9. Нет encrypted/password-protected container, если он не поддерживается.
10. Renderer может открыть документ в изолированном временном каталоге.

Macro-enabled `.docm`, старый `.doc`, произвольный ZIP и повреждённый OOXML отклоняются.

Не доверяй одному magic-byte check: обычный ZIP ещё не является DOCX.

## 6. StorageModule

Минимальный контракт:

```text
put(stream, key, contentType, expectedSize?)
openReadStream(key)
stat(key)
delete(key)
```

Signed URL не добавляй, пока нет реального сценария выдачи файла.

Требования:

- production bucket приватный;
- credentials имеют минимальные права на нужный prefix/bucket;
- object key генерируется сервером, например `orders/{orderId}/source/{fileId}.docx`;
- metadata не содержит персональные данные и исходное имя;
- upload/download используют streaming;
- delete идемпотентен: отсутствующий object считается уже удалённым;
- retry ограничен и не дублирует metadata;
- storage error преобразуется в безопасный application error;
- для тестов используется in-memory/fake adapter с тем же контрактом;
- локальная файловая система Railway не является production adapter.

Если используется S3-compatible provider, не привязывай бизнес-код к AWS SDK types.

## 7. Временные файлы

Source DOCX остаётся временным до будущего подтверждения оплаты.

На этапе 3 реализуй:

- замена файла помечает предыдущий как неактуальный и планирует удаление;
- отмена заказа планирует удаление текущего файла;
- failed/rejected upload удаляется или переводится в quarantine по утверждённой политике;
- metadata и audit сохраняются после удаления object;
- ошибка удаления имеет retry и видимый `DELETE_FAILED`, а не маскируется;
- individual handwriting к этой политике не относится.

Не реализуй правило «10 минут после invoice»: InvoiceModule ещё отсутствует. Подготовь сервис очистки так, чтобы этап платежей мог вызвать его через публичный контракт.

## 8. Асинхронный анализ

Загрузка Telegram не должна ждать LibreOffice и полный анализ внутри одного update handler.

Используй существующий durable job механизм, если он уже реализован. Если его нет, добавь минимальный PostgreSQL-backed job только для `ANALYZE_DOCUMENT`, соблюдая ADR-004:

- job создаётся в транзакции вместе с `OrderFile.READY` и `DocumentAnalysis.PENDING`;
- уникальный idempotency key на analysis version;
- lease/locking не допускает параллельную обработку одного анализа;
- retries только для временных ошибок;
- повреждённый/неподдерживаемый документ завершается `FAILED` без бессмысленных повторов;
- пользователь получает уведомление после commit через отдельный безопасный вызов/job;
- restart не теряет задачу.

Не создавай универсальную очередь уровня BullMQ. Реализуй минимальный механизм или используй уже установленную PostgreSQL job library после оценки.

## 9. Анализ структуры документа

Результат должен включать только факты, необходимые будущему PricingModule:

- число sections;
- размеры и ориентации бумаги по section;
- поля страниц;
- наличие explicit page breaks;
- количество paragraphs, tables и embedded images;
- категории/признаки форматирования: headings, bold, italic, underline, text colors;
- наличие A3;
- предупреждения о неподдерживаемых элементах;
- версии parser/renderer.

На этом этапе:

- курсив фиксируется как форматирование, но не считается отдельным инструментом;
- bold/color/underline только обнаруживаются, правила доплаты не применяются;
- embedded images считаются кандидатами в рисунки, но сложность и цена не определяются;
- текст документа не сохраняется целиком в analysis JSON;
- изображения не извлекаются в постоянное хранилище без реальной необходимости;
- неизвестный элемент создаёт warning, если документ можно безопасно продолжить, либо failure code, если результат недостоверен.

Используй стабильные внутренние коды warnings/errors, а пользовательский текст формируй отдельно.

## 10. Подсчёт страниц

Количество страниц нельзя получать только из `document.xml`, количества разрывов или статистики Word.

Рекомендуемый pipeline:

```text
DOCX
  -> изолированный временный каталог
  -> LibreOffice headless adapter
  -> PDF
  -> проверка PDF
  -> подсчёт страниц
  -> удаление временного каталога
```

Требования:

- adapter имеет timeout и принудительное завершение зависшего процесса;
- каждому job — отдельный случайный temp directory;
- command arguments передаются массивом, не конкатенируются в shell string;
- renderer работает с минимальными правами и без доступа к секретам;
- output PDF ограничен по размеру;
- stderr не возвращается клиенту и проходит redaction;
- renderer name/version и набор шрифтов фиксируются в результате;
- временные DOCX/PDF удаляются в `finally`;
- отсутствие LibreOffice не подменяется приблизительным page count;
- при невозможности достоверного рендера analysis становится `FAILED`, invoice в будущем блокируется.

Перед полной реализацией сделай Railway spike: доступность LibreOffice, шрифтов, memory, timeout и writable temp directory. Если обычный Railway build не поддерживает renderer, зафиксируй блокер и варианты отдельного worker deployment, но не добавляй Docker без решения владельца.

## 11. A3 и другие предупреждения

Если анализ обнаружил A3:

- заказ не блокируется автоматически;
- клиент получает понятное предупреждение о риске деформации/заломов;
- подтверждение связано с конкретным `DocumentAnalysis.id`, а не только с заказом;
- после замены файла прежнее согласие недействительно;
- timestamp и actor сохраняются в Order/Event;
- без согласия нельзя считать документ готовым для будущего quote.

Неподдерживаемый размер бумаги должен блокировать готовность анализа, пока владелец не утвердил обработку. Не масштабировать документ молча.

## 12. Конкуренция и идемпотентность

Обязательные сценарии:

- два одинаковых Telegram updates не создают два заказа/файла/jobs;
- две параллельные команды «Новый заказ» дают один активный draft;
- замена файла во время анализа не делает старый результат текущим;
- завершившийся старый analysis не перезаписывает новый;
- отменённый заказ не возвращается в `CONFIGURING` после позднего job;
- повторное A3 confirmation не создаёт противоречивое состояние;
- storage upload завершился, а DB transaction упала — orphan object обнаруживается и удаляется reconciliation job/manual cleanup;
- DB commit прошёл, а уведомление не отправилось — анализ остаётся завершённым, уведомление можно повторить.

Используй optimistic `version`, unique constraints и условные updates, а не process-local mutex.

## 13. Безопасность и приватность

- Проверяй владельца заказа на каждой операции и callback, защита от IDOR обязательна.
- Администратор не получает доступ к документу только потому, что знает public ID; нужен явный admin guard.
- Public ID непредсказуем и не заменяет авторизацию.
- Не логировать содержимое документа, filename вместе с Telegram ID, Telegram download URL, object key с signed query и raw XML.
- Пользовательские filename показываются только после безопасной нормализации управляющих символов и ограничения длины.
- Не использовать имя файла как shell argument output path.
- Parser и renderer не выполняют embedded links/macros/scripts.
- Ограничить число попыток загрузки и активных analysis jobs одного пользователя.
- Все ошибки клиенту нейтральны; внутренний failure code доступен администратору без stack trace.

## 14. Тестовые DOCX

Создай минимальные fixtures без персональных данных:

- обычный текст на одной странице;
- несколько страниц;
- headings, bold, italic, underline, colors;
- таблица;
- embedded image;
- A4 portrait/landscape;
- A3;
- разные sections и page breaks;
- повреждённый ZIP;
- ZIP без обязательных OOXML parts;
- path traversal entry;
- zip bomb-like fixture, сгенерированный безопасно в тесте без хранения огромного файла;
- password-protected/encrypted sample, если parser умеет надёжно его выявить.

Golden fixtures должны иметь ожидаемый analysis JSON и page count для зафиксированной версии renderer/fonts.

## 15. Тесты

### Unit

- state transitions заказа;
- ownership и запрет изменения закрытого заказа;
- filename normalization;
- extension/MIME/signature/OOXML validation;
- ZIP limits и path traversal;
- A3 consent связан с analysis version;
- warning/error mapping;
- storage key не зависит от пользовательского имени;
- cleanup decision не удаляет актуальный файл.

### Integration

- migrations применяются на чистую PostgreSQL;
- unique active draft работает при конкуренции;
- только один текущий source file;
- analysis/job создаются атомарно;
- старый analysis не становится текущим после замены;
- fake/S3 adapter проходит общий contract test;
- object metadata и checksum сохраняются корректно;
- cleanup retry переводит статус предсказуемо.

### Renderer integration

- реальные DOCX рендерятся LibreOffice adapter;
- page count совпадает с golden expectations;
- A3 и section sizes определяются;
- timeout завершает процесс;
- временные каталоги удаляются после success/failure;
- отсутствие renderer возвращает стабильный failure code.

### E2E с fake Telegram и storage

- клиент создаёт draft и проходит выбор параметров;
- другой пользователь не может открыть/изменить заказ;
- валидный DOCX принимается и ставится в анализ;
- слишком большой/повреждённый/не DOCX отклоняется;
- завершённый анализ показывает безопасную сводку;
- A3 требует подтверждения;
- замена документа инвалидирует старый анализ и A3 consent;
- отмена планирует cleanup;
- повторный update не дублирует данные;
- Pricing/payment actions отсутствуют.

Не отправляй реальные Telegram-сообщения и не используй production bucket в автоматических тестах.

## 16. Конфигурация

Добавь только реально используемые переменные, например:

```env
DOCUMENT_MAX_SIZE_BYTES=
DOCUMENT_ANALYSIS_TIMEOUT_MS=
DOCUMENT_MAX_ZIP_ENTRIES=
DOCUMENT_MAX_UNCOMPRESSED_BYTES=
DOCUMENT_MAX_COMPRESSION_RATIO=

STORAGE_PROVIDER=s3
STORAGE_BUCKET=
STORAGE_REGION=
STORAGE_ENDPOINT=
STORAGE_ACCESS_KEY_ID=
STORAGE_SECRET_ACCESS_KEY=

LIBREOFFICE_PATH=
LIBREOFFICE_TIMEOUT_MS=
```

Требования:

- числовые параметры имеют безопасные диапазоны;
- production не запускается с fake/local storage;
- storage secret и endpoint credentials проходят redaction;
- `LIBREOFFICE_PATH` проверяется worker-ом понятной диагностикой;
- `.env.example` содержит placeholders;
- не добавлять будущие цены и параметры плоттера.

Не дублируй переменные с одинаковым смыслом. Если provider использует стандартную credential chain, документируй её и не вводи лишние aliases.

## 17. Документация

После реализации обнови:

- `docs/architecture/modules.md` — фактические публичные контракты;
- `docs/architecture/storage.md` — выбранный provider и ключи;
- `docs/business/order-lifecycle.md` — только реализованные переходы;
- `docs/development/environment.md` — storage/document/renderer env;
- `docs/development/testing.md` — fixtures и renderer tests;
- `docs/development/implementation-status.md` — фактический статус;
- ADR для выбранного object storage provider;
- ADR для document renderer, если LibreOffice подтверждён или заменён.

Не помечай этап завершённым, если production storage или достоверный page renderer остаются непроверенными.

## 18. Проверка перед завершением

Выполни минимум:

```text
npm run lint
npm run format:check
npm test
npm run test:e2e
npm run build
npm run prisma:generate
npm run prisma:migrate:deploy
git diff --check
```

Также выполни отдельные integration suites для PostgreSQL, storage contract и LibreOffice renderer.

Проверь:

- нет настоящих storage/Telegram credentials в Git;
- `.env`, downloaded DOCX, rendered PDF, temp directories и test outputs игнорируются;
- production code не использует локальный Railway disk как постоянное хранилище;
- бизнес-модули следующих этапов не созданы;
- миграция не содержит неиспользуемую будущую schema;
- обработка большого/вредоносного файла не вызывает unbounded memory/disk usage;
- все DB-dependent и renderer-dependent проверки реально запускались, иначе явно зафиксирован блокер.

## Критерии завершения

Этап завершён, только если:

1. Клиент может создать, продолжить и отменить один активный черновик.
2. Все операции заказа проверяют владельца и допустимое состояние.
3. DOCX загружается streaming-ом с лимитами, checksum и безопасным object key.
4. Расширение, MIME, OOXML structure, ZIP limits и XML safety проверяются сервером.
5. Production-файл хранится в private object storage, а не на ephemeral disk.
6. Page count получен воспроизводимым renderer, а не эвристикой XML.
7. Результат анализа версионирован и не перезаписывается поздним job.
8. A3 требует согласия, связанного с конкретным анализом.
9. Замена/отмена файла запускает надёжную очистку без удаления актуального объекта.
10. Повторные updates/jobs безопасны.
11. Unit, integration, renderer и e2e тесты проходят.
12. Pricing, invoice, payment, compiler и G-code не реализованы.
13. Документация соответствует фактическому коду.

## Формат итогового отчёта

После реализации сообщи только:

- какие модули, migrations и зависимости добавлены;
- какой storage provider и renderer выбраны;
- какие ограничения файлов установлены;
- какие проверки и golden fixtures прошли;
- что не удалось проверить;
- какие решения нужны перед этапом 4.

После этого остановись и не начинай PricingModule без явного разрешения.

## Официальные источники

- [Telegram Bot API — Document и getFile](https://core.telegram.org/bots/api)
- [LibreOffice command-line parameters](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html)
- [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- [Open Packaging Conventions](https://learn.microsoft.com/en-us/previous-versions/windows/desktop/opc/open-packaging-conventions-overview)
