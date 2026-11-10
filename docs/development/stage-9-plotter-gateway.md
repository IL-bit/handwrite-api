# Этап 9 — PlotterGatewayModule и локальный агент

## Роль

Ты работаешь как Senior/Staff Engineer с опытом NestJS, защищённых device protocols, GRBL, Serial/TCP transport, отказоустойчивых job leases и локальных production agents.

Реализуй безопасную интеграцию между backend и физическим плоттером:

```text
NestJS backend
  -> PlotterGateway API
  <- исходящее защищённое соединение local agent
  -> manifest/NC download

Local agent на ноутбуке владельца
  -> проверка profile/checksums
  -> подтверждение оператора
  -> выбранный GRBL transport
  -> ESP32/GRBL
  <- ok/error/alarm/status
  -> события выполнения в backend
```

Local agent не является удалённым shell. Он принимает только типизированные production assignments и validated artifacts, созданные этапом 7.

Перед изменениями изучи:

- `AGENTS.md`, если он существует;
- `docs/architecture/overview.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/events.md`;
- `docs/architecture/storage.md`;
- `docs/architecture/compiler.md`;
- `docs/architecture/plotter.md`;
- `docs/architecture/risks.md`;
- `docs/business/production-queue.md`;
- `docs/development/environment.md`;
- `docs/development/testing.md`;
- `docs/development/stage-7-production-nc.md`;
- фактический backend, migrations, plotter profile, NC manifest, operator runbook и hardware acceptance предыдущего этапа;
- текущее состояние Git и незакоммиченные изменения.

Не начинай streaming на реальном оборудовании, пока этап 7 не подтвердил hardware profile, G-code subset и safety tests. Не перезаписывай пользовательские изменения.

## Цель

После этапа:

1. Администратор регистрирует одно доверенное plotter device и local agent.
2. Агент безопасно аутентифицируется и отправляет heartbeat.
3. Агент получает ровно одно назначенное production assignment через lease/fencing token.
4. Агент скачивает только разрешённый manifest/NC и проверяет все checksums.
5. Агент независимо повторно проверяет G-code allowlist, profile и workspace.
6. Оператор локально подтверждает лист, инструмент, origin/homing и запуск.
7. Агент передаёт команды GRBL с корректным backpressure и обрабатывает `ok`, `error`, `alarm` и status.
8. Между страницами/инструментами агент безопасно останавливается и ждёт локального подтверждения.
9. Backend получает идемпотентные события, progress и итог.
10. Разрыв связи не приводит к автоматическому дублированию физической работы.
11. Аварийная остановка доступна локально и имеет приоритет над backend.
12. После успешного выполнения backend завершает `ProductionRun` и переводит заказ по существующим правилам.

Физический запуск требует двух независимых условий:

- администратор разрешил конкретный production run на backend (`ARMED` с коротким TTL);
- оператор локально подтвердил профиль, лист, инструмент, origin/homing и начало выполнения.

Ни assignment, ни Telegram-кнопка, ни восстановление связи сами по себе не должны запускать движение.

## Границы этапа

### Входит

- backend `PlotterGatewayModule`;
- отдельное приложение local agent;
- device enrollment, credential rotation/revocation;
- outbound HTTPS agent-backend protocol;
- heartbeat/capabilities;
- assignment claim/lease/fencing;
- scoped manifest/NC download;
- local checksum/profile validation;
- один подтверждённый transport agent -> ESP32/GRBL;
- GRBL handshake, status и line streaming;
- manual tool/page change;
- local pause/abort/emergency actions;
- progress/events/reconciliation;
- simulator, integration и hardware tests;
- Windows operator runbook.

### Не входит

- удалённый shell, PowerShell или произвольные команды;
- загрузка/исполнение произвольного файла;
- автоматическое обновление agent binary;
- публичный inbound port на ноутбуке;
- управление плоттером из Telegram напрямую;
- автоматический resume после потери питания/позиции;
- несколько одновременных плоттеров в production;
- распределённое планирование парка устройств;
- камеры/computer vision;
- автоматическая смена ручек/листов;
- изменение GRBL `$` settings;
- cloud-to-serial прямое соединение;
- обещание exactly-once физического выполнения, которое невозможно гарантировать только сетью/БД.

## Блокирующие решения и hardware spike

До реализации production adapter необходимо подтвердить:

1. Фактический transport ноутбук -> ESP32: USB Serial, Bluetooth Serial, TCP/Wi-Fi либо другой.
2. Serial port identifier/поиск устройства или IP/port для TCP.
3. Baud rate и framing.
4. Версия GRBL/ESP32 firmware и формат ответов.
5. Размер RX buffer и рекомендованный streaming protocol.
6. Поддержка realtime commands `?`, `!`, `~`, Ctrl-X и их точное поведение.
7. Формат status reports и состояния `Idle`, `Run`, `Hold`, `Alarm`.
8. Поведение после reset/disconnect.
9. Homing/soft limits/position persistence.
10. Может ли operator безопасно восстановить origin после ошибки.
11. Способ локального UI: foreground CLI рекомендуется для первого production варианта.
12. Как запускать агент на Windows: вручную, Task Scheduler или service wrapper.
13. Допустимо ли агенту завершить уже начатый NC при потере backend-связи. Рекомендация: при присутствующем операторе и исправном локальном safety controller завершить только текущий файл; не начинать следующий файл, инструмент или страницу и потребовать reconciliation. Если локальная безопасность не гарантирована — остановиться по утверждённой GRBL policy.
14. Backend-agent transport: рекомендуется HTTPS long polling/short polling с lease вместо обязательного WebSocket.
15. Storage host, который агенту разрешено использовать для artifact download.

Не реализуй одновременно Serial и TCP «на будущее». Выбери один подтверждённый transport, второй остаётся будущим adapter-ом.

## Архитектурные границы

```text
Backend
  ProductionModule
    -> PlotterGatewayModule
         -> device registry
         -> assignment/lease API
         -> event ingestion
         -> reconciliation
         -> scoped artifact access

Local Agent
  Agent API client
  Assignment manager
  Artifact validator
  Local safety controller
  GrblTransportPort
  GrblProtocolEngine
  Local state store
  Operator CLI
```

- ProductionModule остаётся источником production job/run/operation state.
- PlotterGateway переводит device protocol в типизированные production commands/events.
- Agent не читает PostgreSQL и не получает Prisma schema.
- Agent не имеет общих cloud credentials к object storage; получает только короткоживущий scoped download.
- Agent не рассчитывает цену, заказ и очередь.
- Backend не открывает Serial/TCP соединение к ESP32.
- GRBL transport не знает HTTP/backend protocol.
- Operator CLI не формирует raw G-code.

## Размещение local agent

Agent — отдельный deployable process, а не Nest provider внутри Railway.

Предпочтительная структура без тяжёлого monorepo framework:

```text
apps/
  plotter-agent/
    src/
      main.ts
      config/
      api/
      assignments/
      artifacts/
      grbl/
      safety/
      state/
      ui/
    test/
    package.json                # только если существующий workspace требует отдельный package
```

Если проект уже использует npm workspaces, интегрируй agent туда. Если нет, оцени минимальный workspace setup и не добавляй Nx/Turborepo без необходимости.

Общий код разрешён только для стабильных protocol schemas/checksums. Не связывай agent с backend internal services/types через прямой импорт из `src/modules`.

## 1. Backend-модели

### PlotterDevice

```text
PlotterDevice
- id
- code: unique
- displayName
- status: ENROLLING | ACTIVE | DISABLED | RETIRED
- plotterProfileId/version
- agentVersion: nullable
- capabilities: JSON
- lastSeenAt: nullable
- lastState: OFFLINE | IDLE | CLAIMED | RUNNING | PAUSED | ALARM | ERROR
- createdAt
- updatedAt
```

### AgentCredential

```text
AgentCredential
- id
- deviceId
- tokenHash
- tokenPrefix
- status: ACTIVE | REVOKED | EXPIRED
- issuedAt
- expiresAt: nullable
- lastUsedAt: nullable
- revokedAt: nullable
- rotatedFromId: nullable
```

### PlotterAssignment

```text
PlotterAssignment
- id
- productionRunId
- deviceId
- status: OFFERED | CLAIMED | DOWNLOADED | AWAITING_OPERATOR | ARMED | START_AUTHORIZED | EXECUTING | PAUSED | COMPLETED | FAILED | ABORTED | RECONCILIATION_REQUIRED
- leaseEpoch
- leaseTokenHash
- leaseExpiresAt
- armedAt: nullable
- armedExpiresAt: nullable
- startAuthorizationId: nullable
- startAuthorizationExpiresAt: nullable
- executionLockAt: nullable
- reconciliationRequiredAt: nullable
- manifestArtifactId
- manifestChecksum
- plotterProfileId/version/checksum
- claimedAt: nullable
- executionStartedAt: nullable
- completedAt: nullable
- lastSequenceNumber
- version
- createdAt
- updatedAt
```

### PlotterExecutionEvent

```text
PlotterExecutionEvent
- id
- assignmentId
- deviceId
- leaseEpoch
- sequenceNumber
- type
- payload: validated JSON
- occurredAtAgent
- receivedAtBackend
- idempotencyKey
```

Unique `(assignmentId, sequenceNumber)` и `idempotencyKey`.

`deviceId` назначается backend/admin scheduler до claim. Агент не выбирает произвольный job из общей производственной очереди.

## 2. Device enrollment

Рекомендуемый flow:

1. Администратор создаёт device с конкретным verified `PlotterProfile`.
2. Backend генерирует high-entropy one-time enrollment token и показывает один раз.
3. Оператор запускает agent с backend URL, device code и enrollment token.
4. Agent проверяет TLS и отправляет enrollment request.
5. Backend связывает token/device и выдаёт отдельный long-lived agent credential.
6. Enrollment token немедленно инвалидируется.
7. Agent сохраняет credential в защищённом local store.
8. Администратор подтверждает activation и видит fingerprint/capabilities.

Требования:

- токены генерируются CSPRNG;
- в БД хранится hash, не plaintext;
- token показывается только один раз;
- token нельзя передавать через query string;
- enrollment имеет short TTL и rate limit;
- повторное использование отклоняется;
- credential привязан к device;
- rotation создаёт новый credential и ограниченный overlap либо немедленно отзывает старый по утверждённой policy;
- disable device блокирует новые assignments;
- секреты не логируются.

Для high-entropy API token допустим SHA-256/HMAC hash с constant-time comparison; не используй медленный password hash без оценки необходимости. Пароли пользователей и device tokens — разные модели угроз.

## 3. Хранение credential на Windows

Предпочитай OS-protected storage: Windows Credential Manager/DPAPI через поддерживаемую библиотеку или небольшой platform adapter.

Если первый прототип использует `.env`/config file:

- файл находится вне Git/workspace;
- ACL ограничен текущим Windows user/service account;
- startup проверяет permissions и предупреждает об unsafe access;
- token никогда не печатается в console/log;
- документирована rotation;
- production setup не использует token в command-line arguments, видимых другим процессам.

Agent не хранит bot token, `DATABASE_URL`, storage secret key или wallet secrets.

## 4. Backend-agent protocol

Предпочтительный MVP — versioned HTTPS JSON API с исходящими запросами агента:

```text
POST /agent/v1/heartbeat
POST /agent/v1/assignments/claim
POST /agent/v1/assignments/{id}/renew
POST /agent/v1/assignments/{id}/events
POST /agent/v1/assignments/{id}/release
GET  /agent/v1/assignments/{id}/manifest
POST /agent/v1/assignments/{id}/artifact-url
```

Фактические маршруты могут отличаться, но protocol version обязателен.

Требования:

- TLS обязателен;
- bearer/device credential только в header;
- каждый запрос связывается с device identity;
- request body имеет строгую schema/size limit;
- timestamps, IDs и enums валидируются;
- неизвестные поля запрещены;
- rate limits per device;
- clock skew учитывается, но backend clock остаётся source of truth для lease;
- response не раскрывает другие devices/jobs;
- agent retry использует idempotency key/backoff/jitter;
- protocol errors имеют стабильные codes;
- breaking changes создают `/v2`, а не молча меняют `/v1`.
- `claim` возвращает только заранее назначенный этому device assignment; endpoint не является способом просматривать или выбирать общую очередь.
- после `executionLockAt` endpoint `release` запрещён до явного reconciliation.

WebSocket не требуется для одного плоттера. Long polling можно добавить, если обычный polling создаёт лишнюю задержку, но lease/event semantics остаются теми же.

## 5. Heartbeat и capabilities

Heartbeat содержит только:

```text
deviceId
agentVersion
protocolVersion
state
activeAssignmentId: nullable
leaseEpoch: nullable
transportKind
firmware identity: nullable
profile checksum
lastLocalEventSequence
health summary
sentAt
```

Не отправлять:

- document text;
- NC content;
- Windows username/path;
- полный COM device descriptor без необходимости;
- credential;
- arbitrary logs.

Backend помечает device offline после timeout, но offline не означает, что физическое выполнение остановилось. Active assignment переводится в `RECONCILIATION_REQUIRED`, а не автоматически выдаётся другому устройству.

Heartbeat не является safety interlock. Потеря heartbeat не должна сама отправлять realtime-команду GRBL: решение о безопасной остановке принимает локальный safety controller по утверждённой policy.

## 6. Assignment и lease

Backend заранее назначает device только job, который:

- `READY_TO_PRINT`;
- не имеет active assignment/run на другом device;
- предназначен для совместимого verified profile;
- не имеет payment/media/safety hold;
- содержит validated manifest/NC checksums.

Claim выполняется transactionally:

1. Администратор или scheduler назначает совместимый job конкретному device.
2. Agent запрашивает только своё assignment.
3. Backend блокирует assignment/job через DB locking/conditional update.
4. Создаёт новый `leaseEpoch`.
5. Выдаёт random lease token один раз и `leaseExpiresAt`.
6. Agent сохраняет token только на время assignment.

Каждый event/renew содержит assignment ID, epoch и lease token. Старый epoch является fencing token и больше не принимается.

Lease защищает координацию до физического запуска, но не гарантирует exactly-once физическое действие. При принятии `EXECUTION_START_REQUESTED` backend атомарно устанавливает `executionLockAt` и возвращает одноразовое start authorization для того же epoch. После этого истечение lease никогда автоматически не освобождает и не переназначает job; снять execution lock можно только terminal event или ручной reconciliation.

## 7. Политика потери lease/связи

До начала физического выполнения:

- агент прекращает запуск при невозможности renew;
- assignment можно безопасно release/reclaim;
- скачанные artifacts остаются локальным cache только до TTL/cleanup.

Перед началом физического выполнения:

- backend assignment должен быть `ARMED` и `armedExpiresAt > now`;
- agent должен иметь действующий lease/epoch;
- local operator подтверждает safety checklist;
- agent отправляет `EXECUTION_START_REQUESTED`;
- request содержит idempotency key и точный operation/artifact ID;
- backend атомарно фиксирует execution lock и возвращает start authorization, связанный с assignment, epoch, operation, manifest checksum и коротким TTL;
- повтор того же request после потерянного HTTP-ответа возвращает тот же authorization, а не создаёт новый lock;
- agent начинает streaming только после этого ответа и повторной локальной проверки.

Если start authorization истёк до отправки первой GRBL-команды, agent не начинает движение и переводит assignment в reconciliation. Просроченное разрешение нельзя использовать для другой operation.

После начала streaming:

- агент может продолжить текущий NC только по утверждённой policy;
- агент не начинает следующий NC/tool/page без backend reconciliation;
- backend помечает assignment `RECONCILIATION_REQUIRED`;
- job не назначается повторно автоматически;
- после reconnect agent отправляет journal с последним acknowledged line и фактическим GRBL state;
- оператор решает: завершено, failed, abort или reprint;
- автоматический resume с произвольной строки запрещён.
- истёкшее `ARMED` разрешение не влияет на уже установленный execution lock, но никогда не разрешает следующий artifact.

Это предотвращает двойное нанесение текста при сетевой неопределённости.

## 8. Artifact download

Agent сначала получает manifest через авторизованный backend contract, затем запрашивает scoped URL каждого artifact.

Требования:

- artifact входит в конкретный assignment manifest;
- URL имеет короткий TTL и read-only scope;
- host входит в agent allowlist;
- HTTPS обязателен;
- redirects либо запрещены, либо разрешены только на allowlisted storage hosts;
- download streaming с size/time limits;
- SHA-256 и size сверяются до использования;
- partial file получает временное случайное имя и удаляется при ошибке;
- atomic rename только после validation;
- cache path строится из внутренних IDs, не filenames;
- manifest signature/checksum сверяется;
- после assignment cache удаляется по policy;
- agent никогда не загружает URL, присланный оператором/Telegram.

## 9. Повторная локальная валидация

Нельзя полностью доверять даже backend artifact. Перед выполнением agent:

1. Проверяет manifest schema/version/checksum.
2. Проверяет device profile ID/version/checksum.
3. Проверяет artifact checksum/size.
4. Парсит NC строгим parser-ом того же protocol schema/version.
5. Проверяет command allowlist.
6. Проверяет units, positioning mode, coordinates, Z и feeds.
7. Проверяет safe start/final pen-up state.
8. Проверяет page/tool sequence.
9. Сравнивает parsed summary с manifest statistics.

Agent использует общий стабильный protocol package либо независимо реализованный validator с contract tests. Он не импортирует backend Nest services.

Любое несовпадение блокирует запуск и отправляет безопасный failure code.

## 10. GrblTransportPort

Контракт выбранного transport:

```text
open()
close()
write(bytes)
onData(callback)
onDisconnect(callback)
getIdentity()
```

Для Serial adapter:

- port и baud валидируются;
- auto-detect допускается только по allowlisted VID/PID/serial number и с local confirmation;
- нельзя автоматически выбирать первый COM port;
- exclusive open;
- reconnect не запускает streaming автоматически;
- bytes/lines имеют limits;
- raw serial data не логируется целиком в production.

Для TCP adapter:

- IP/host/port задаются локальной конфигурацией, не backend assignment;
- запрет arbitrary remote hosts;
- connect/read/write timeouts;
- локальная сеть считается недоверенной;
- reconnect требует повторного GRBL handshake.

Реализуй только подтверждённый adapter. Fake transport обязателен для tests.

## 11. GRBL handshake

После открытия transport агент не начинает job сразу.

Handshake:

1. Дождаться startup banner либо выполнить безопасный status query по подтверждённой firmware policy.
2. Определить firmware identity/version.
3. Убедиться, что controller не находится в `Alarm/Run/Hold` неизвестного процесса.
4. Получить/сверить settings snapshot, если это безопасно и поддерживается.
5. Сверить units/profile/limits/homing prerequisites.
6. Потребовать local operator confirmation origin/homing.
7. Перейти в `READY` только при `Idle` и поднятом пере по подтверждаемой модели.

Agent не отправляет `$X`, `$H`, reset или settings автоматически без отдельного локального действия и profile policy. Разблокировка alarm не должна скрывать физическую проблему.

## 12. GRBL protocol engine

Protocol engine отделён от transport и понимает:

- line acknowledgements `ok`;
- `error:<code>`;
- `ALARM:<code>`;
- status reports `<...>`;
- startup/reset banner;
- realtime commands по verified firmware;
- partial/multiple lines в одном transport chunk;
- CR/LF normalization;
- timeout и disconnect.

Не считай `write()` подтверждением выполнения. Команда считается принятой только после `ok`; физическое завершение файла подтверждается после всех acknowledgements и состояния controller `Idle`/эквивалента.

Parser:

- имеет limits на line/buffer size;
- строго валидирует known formats;
- сохраняет unknown firmware line как bounded diagnostic event, но не как success;
- не падает от fragmented bytes;
- не выполняет текст как команду;
- не логирует весь G-code по умолчанию.

## 13. Streaming и backpressure

Выбери алгоритм после hardware spike:

### Простой send-response

Отправлять одну строку и ждать `ok/error`. Это медленнее, но проще и безопаснее для первого production варианта.

### Character-counting buffer

Разрешён только если подтверждены размер RX buffer и поведение firmware. Агент учитывает bytes каждой неполучившей `ok` строки и никогда не переполняет buffer.

Общие требования:

- порядок строк неизменяем;
- пустые/comments обрабатываются детерминированно;
- максимальная длина строки проверяется до отправки;
- timeout на acknowledgement;
- `error/alarm` немедленно останавливает подачу новых строк;
- progress основан на acknowledged executable lines, но UI явно не называет его физически завершённым рисунком;
- после последнего `ok` агент ждёт `Idle` и проверяет final safe state;
- disconnect/timeout переводит session в неопределённое состояние и требует reconciliation;
- автоматическая повторная отправка неподтверждённой draw-команды запрещена без доказанного controller state.

## 14. Tool/page operations

Manifest содержит отдельные NC по странице и инструменту.

Agent:

1. Показывает локально page/tool/checksum.
2. Требует подтверждение установки листа и инструмента.
3. Проверяет controller `Idle` и pen-up prerequisite.
4. Выполняет только один NC artifact.
5. Ждёт подтверждённого завершения.
6. Отправляет operation result backend.
7. Не начинает следующий artifact до local confirmation.

Backend Telegram-кнопка может показывать status, но не заменяет локальное подтверждение у физического устройства.

Remote callback «продолжить» запрещён как единственное условие смены инструмента.

Перед каждым следующим artifact требуется новое локальное подтверждение. Backend может разрешить операцию, но не инициирует её без физического оператора.

## 15. Локальный safety controller

Локальные действия имеют приоритет:

```text
PAUSE
RESUME
ABORT
EMERGENCY_RESET
STATUS
```

Точное соответствие `!`, `~`, Ctrl-X и другим realtime commands определяется verified firmware profile.

Требования:

- hotkey/CLI доступен без backend связи;
- `ABORT/RESET` требует подтверждения, кроме физической аварийной кнопки;
- после reset job не возобновляется автоматически;
- состояние становится `RECONCILIATION_REQUIRED`;
- причина/actor/local timestamp сохраняются в local journal и отправляются backend после reconnect;
- агент напоминает, что software stop не заменяет физический emergency stop;
- remote backend не может скрыто отменить local safety lock;
- перед start локально показывается safety checklist этапа 7.

## 16. Local state store/journal

Agent должен переживать restart и network outage.

Храни локально минимальный journal:

```text
deviceId
activeAssignmentId
leaseEpoch
manifest checksum
artifact checksums
session state
current operation
last sent line index
last acknowledged line index
last controller state
monotonic event sequence
pending backend events
timestamps
```

Требования:

- atomic write/replace;
- fsync/достаточная durability перед физически значимым переходом;
- checksum/schema version;
- corruption detection;
- file path внутри dedicated agent data directory;
- ACL для service user;
- credential хранится отдельно;
- NC cache и journal не содержат document text сверх самих validated artifacts;
- после restart active session не продолжается автоматически;
- operator видит recovery/reconciliation screen;
- pending events отправляются идемпотентно по sequence number.
- journal и artifacts terminal assignment не удаляются, пока backend не вернул durable completion receipt с assignment ID, final sequence и terminal state.

SQLite допустим, если уже оправдан надёжностью state/journal. Не добавляй полноценную локальную БД без необходимости; atomic versioned JSON может быть достаточен для одного active assignment.

## 17. Состояния AgentSession

```text
OFFLINE
-> CONNECTING
-> IDLE
-> CLAIMED
-> DOWNLOADING
-> VALIDATING
-> AWAITING_OPERATOR
-> CONNECTING_GRBL
-> READY_TO_START
-> START_AUTHORIZED
-> STREAMING
-> WAITING_FOR_IDLE
-> PAUSED_FOR_TOOL_CHANGE
-> COMPLETED

Любое активное состояние
-> PAUSED | FAILED | ABORTED | RECONCILIATION_REQUIRED
```

Переходы реализуются одной явной state machine. Нельзя менять статус из произвольных callbacks transport/API.

Каждый физически значимый переход сначала сохраняется в journal, затем отправляется backend.

## 18. События agent -> backend

Минимальные типы:

```text
ASSIGNMENT_CLAIMED
ARTIFACTS_DOWNLOADED
VALIDATION_SUCCEEDED
VALIDATION_FAILED
OPERATOR_CONFIRMED
GRBL_CONNECTED
EXECUTION_START_REQUESTED
EXECUTION_STARTED
PROGRESS_REPORTED
PAUSED
RESUMED
TOOL_CHANGE_REQUIRED
OPERATION_COMPLETED
GRBL_ERROR
GRBL_ALARM
TRANSPORT_DISCONNECTED
EXECUTION_COMPLETED
EXECUTION_FAILED
EXECUTION_ABORTED
RECONCILIATION_REQUIRED
```

Payload имеет отдельную строгую schema для каждого type. Не принимать произвольный JSON blob.

Event содержит:

```text
protocolVersion
assignmentId
deviceId
leaseEpoch
sequenceNumber
eventId/idempotencyKey
type
occurredAtAgent
payload
agentVersion
```

Backend применяет event только если device/assignment/epoch/version допустимы. Duplicate возвращает предыдущий результат, gap sequence вызывает reconciliation, а старый epoch отклоняется.

`occurredAtAgent` считается диагностическим и может иметь clock skew. Источником истины для lease, authorization и state transitions является `receivedAtBackend`; локальные duration/timeout измеряются monotonic clock, а не системным wall clock.

## 19. Backend event handling

В одной короткой transaction:

1. Проверить credential/device/assignment/lease epoch.
2. Проверить idempotency и sequence.
3. Сохранить append-only `PlotterExecutionEvent`.
4. Выполнить допустимый transition assignment/run/operation.
5. Обновить `lastSequenceNumber`.
6. Создать `OrderEvent`/outbox только для значимых бизнес-фактов.

Для `EXECUTION_START_REQUESTED` эта транзакция также проверяет `ARMED` TTL, profile/artifact checksums и устанавливает execution lock. Для terminal event lock закрывается только вместе с допустимым финальным состоянием.

Telegram notifications отправляются после commit.

Progress events не должны раздувать `OrderEvent`; они хранятся отдельно и агрегируются/retention-ятся.

Agent не может сам перевести order в `COMPLETED`; он завершает production run, после чего Production/Orders применяют существующие правила.

После принятия terminal event backend возвращает durable completion receipt. Agent сохраняет его в journal и только после этого очищает assignment cache по retention policy. Потерянный HTTP-ответ приводит к повторной отправке того же event, а не к повторному физическому выполнению.

## 20. Reconciliation

Reconciliation обязательна при:

- lease expiry во время/после streaming;
- agent restart с active journal;
- backend restart с stale assignment;
- transport disconnect;
- unknown GRBL state;
- sequence gap;
- profile/checksum mismatch;
- operator abort/reset;
- conflicting backend/agent status.

Admin UI показывает:

- backend state;
- agent journal summary;
- last acknowledged line;
- last known GRBL state/position;
- active profile/artifact checksums;
- рекомендуемые безопасные действия.

Разрешённые решения администратора:

```text
MARK_OPERATION_COMPLETED
MARK_FAILED
ABORT_AND_REPRINT_PAGE
ABORT_AND_REPRINT_FULL
RELEASE_BEFORE_START
```

После начала streaming обычный `RELEASE_AND_RETRY` запрещён без физической проверки. Любое решение требует причины и audit.

## 21. Backend admin UI

Раздел «Плоттеры»:

- device status/last heartbeat;
- agent/protocol/firmware/profile versions;
- active assignment/run/operation;
- alarm/error summary;
- enrollment/rotate/revoke credential;
- disable device;
- reconciliation queue;
- event timeline без raw G-code/secret;
- link на production job/manifest.

Раздел «Производство» дополняется:

- назначить ready job активному совместимому device;
- ожидать local operator confirmation;
- видеть acknowledged progress;
- видеть tool-change pause;
- не выдавать remote raw command input;
- не позволять Telegram-кнопкой отправить произвольную GRBL-команду.

Все действия защищены admin guard, confirmation screen, optimistic version и audit.

## 22. Agent operator CLI

Первый production UI предпочтительно сделать простым foreground CLI/TUI:

- текущее device/backend/GRBL состояние;
- assignment/order public ID;
- page/tool/operation;
- artifact/profile checksums;
- safety checklist;
- confirm start/tool/page change;
- progress acknowledged/total;
- pause/resume/abort/status;
- понятные error/alarm/reconciliation инструкции.

Не показывать:

- credential;
- full customer identity;
- payment details;
- document text;
- raw storage URL;
- stack trace по умолчанию.

GUI не нужен, если CLI удовлетворяет оператору. Не добавляй Electron.

## 23. Запуск агента на Windows

Первый hardware acceptance выполняется в foreground console, чтобы оператор видел состояние.

После стабилизации допустим:

- Task Scheduler под выделенным Windows user;
- Windows service wrapper только при проверенной graceful stop/interactive safety модели.

Требования:

- один agent process на device;
- process lock/PID lock защищает от двойного запуска;
- graceful shutdown не обрывает streaming молча;
- shutdown во время streaming требует local confirmation либо переводит в reconciliation;
- logs/data/config находятся в явной app data directory;
- log rotation и retention;
- auto-start не запускает физическую работу без operator confirmation;
- agent update выполняется вручную с checksum/signature verification и rollback plan.

## 24. Конфигурация backend

```env
PLOTTER_GATEWAY_ENABLED=true
PLOTTER_AGENT_PROTOCOL_VERSION=1
PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS=
PLOTTER_AGENT_OFFLINE_AFTER_SECONDS=
PLOTTER_ASSIGNMENT_LEASE_SECONDS=
PLOTTER_ASSIGNMENT_RENEW_BEFORE_SECONDS=
PLOTTER_RUN_ARM_TTL_SECONDS=
PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES=
PLOTTER_AGENT_DOWNLOAD_URL_TTL_SECONDS=
PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS=
```

Значения имеют cross-field validation:

- offline timeout > heartbeat interval;
- lease > renew interval с запасом;
- arm TTL достаточно для локальной проверки, но не остаётся действующим неопределённо долго;
- URL TTL достаточен для max artifact size/скорости;
- production требует HTTPS public base URL;
- protocol version фиксирована и поддерживается backend.

Credential encryption/hash keys, если нужны выбранной схемой, генерируются CSPRNG и входят в финальный owner env checklist без самих значений.

## 25. Конфигурация local agent

```env
PLOTTER_AGENT_BACKEND_URL=https://...
PLOTTER_AGENT_DEVICE_CODE=
PLOTTER_AGENT_CREDENTIAL=
PLOTTER_AGENT_DATA_DIRECTORY=
PLOTTER_AGENT_LOG_LEVEL=info
PLOTTER_AGENT_POLL_INTERVAL_MS=
PLOTTER_AGENT_REQUEST_TIMEOUT_MS=

GRBL_TRANSPORT=serial
GRBL_SERIAL_PORT=
GRBL_SERIAL_BAUD_RATE=
GRBL_CONNECT_TIMEOUT_MS=
GRBL_ACK_TIMEOUT_MS=
GRBL_STATUS_POLL_INTERVAL_MS=
GRBL_STREAMING_MODE=send-response
```

Если выбран TCP, serial variables отсутствуют и добавляются только подтверждённые TCP variables.

Правила:

- credential предпочтительно хранится не в `.env`, а OS secure storage; `.env` variable остаётся bootstrap/dev fallback;
- backend URL только HTTPS в production;
- port/host не приходит из assignment;
- data directory разрешается в абсолютный проверенный path, не workspace/root;
- неизвестные transport/mode отклоняются;
- config errors не печатают credential;
- финальный этап перечисляет, что владелец должен заполнить на Railway и отдельно на ноутбуке агента.

## 26. Безопасность

### Backend

- Device credential имеет отдельный auth guard, не Telegram/user auth.
- Credential привязан к одному device и может быть отозван.
- Token hash comparison constant-time.
- Enrollment/claim/events rate-limited.
- Assignment нельзя получить по произвольному ID.
- Agent видит только назначенный job/manifest/artifacts.
- Signed URL read-only и короткоживущий.
- Events проходят schema, sequence, epoch и state validation.
- Raw GRBL command endpoint отсутствует.
- Device не может менять profile/config/job priority/payment/order.
- Логи скрывают token, lease token, signed URL, full NC и personal data.

### Local agent

- Credential защищён OS/file ACL.
- Backend/storage hosts allowlisted.
- TLS certificate verification не отключается.
- Redirects контролируются.
- NC проверяется до выполнения.
- Никакого shell execution по данным assignment.
- Filenames/paths server-generated и проверены внутри data directory.
- Temp/cache cleanup использует точные resolved paths.
- Local API, если появится, слушает только loopback и требует auth; предпочтительно не создавать.
- Agent запускается с минимальными Windows privileges.
- Serial/TCP input ограничен и не интерпретируется как код.
- Logs ротируются и не содержат G-code/customer data без debug opt-in.

### Supply chain

- lockfile обязателен;
- минимальные зависимости;
- native serial package проверяется на поддержку Node.js 24/Windows;
- agent build имеет checksum, version и reproducible release notes;
- binary/package download проверяется оператором;
- автоматическое self-update не реализуется.

## 27. GRBL simulator

Создай детерминированный simulator/fake transport, который поддерживает:

- startup banner;
- `ok` на команды;
- configurable RX buffer;
- fragmented/multiple responses;
- delayed acknowledgements;
- `error:n` на выбранной строке;
- `ALARM:n`;
- status `Idle/Run/Hold/Alarm`;
- disconnect до/после write/ack;
- lost response;
- reset banner;
- realtime pause/resume/reset;
- configurable position/profile identity.

Simulator не должен пытаться идеально эмулировать всю механику. Он проверяет protocol/state/recovery.

## 28. Unit tests backend

- enrollment token TTL/single-use/hash;
- credential auth/rotation/revocation;
- heartbeat/offline state;
- assignment compatibility/profile checks;
- claim/lease/renew/fencing;
- duplicate/stale/gapped events;
- event-to-production transitions;
- no automatic reassignment after execution start;
- reconciliation decisions;
- authorization и DTO extra-field rejection;
- redaction.

## 29. Unit tests agent

- config validation и secret redaction;
- state machine transitions;
- journal atomicity/corruption/recovery;
- manifest/artifact checksum/size/host validation;
- path traversal/cache paths;
- G-code local validation;
- GRBL fragmented line parser;
- `ok/error/alarm/status` handling;
- send-response backpressure;
- acknowledgement timeout;
- no duplicate resend after uncertain state;
- final `Idle` requirement;
- tool/page pauses;
- local pause/resume/abort;
- event sequence/outbox retry;
- duplicate process lock.

## 30. Integration tests

### Backend + PostgreSQL

- migrations from clean database;
- enrollment concurrency;
- one active credential/rotation policy;
- atomic claim;
- lease renew/expiry;
- stale epoch rejection;
- event idempotency/sequence unique constraints;
- active assignment/run uniqueness;
- heartbeat offline + reconciliation;
- completion creates one production/order event;
- revoked device cannot claim/renew/send events.

### Agent + simulator

- handshake -> validate -> stream -> Idle -> complete;
- error/alarm stop;
- disconnect before start safe release;
- disconnect during streaming reconciliation;
- agent restart with active journal;
- backend unavailable before/during operation;
- tool change across two NC files;
- profile/checksum mismatch;
- local abort/reset;
- event retry without duplicates;
- cache cleanup.

### Backend + agent protocol

- real HTTP schemas/version/auth;
- claim/download/events end-to-end;
- short-lived URL expiry;
- network timeout/retry;
- credential revoke while idle/active;
- version incompatibility;
- no cross-device assignment/artifact access.

## 31. E2E tests

С test backend, fake storage и GRBL simulator:

1. Admin enrolls device.
2. Agent authenticates and heartbeats.
3. Paid ready job is assigned once.
4. Agent downloads and validates artifacts.
5. Local operator confirms start.
6. Simulator acknowledges commands.
7. Backend sees progress.
8. Agent pauses for tool/page change.
9. Final Idle completes run/order production state.

Отдельные сценарии:

- client cannot enroll/control/download;
- duplicate claim/event/callback;
- malicious artifact URL/path/checksum;
- unsupported G-code;
- alarm/error;
- lease expires before start;
- lease expires after start;
- backend restart;
- agent restart;
- lost final completion event;
- reconciliation and reprint;
- disabled/revoked device;
- no remote raw command API.

## 32. Hardware acceptance

На реальном ноутбуке/ESP32/плоттере выполнить поэтапно:

### Без движения

1. Enrollment/heartbeat.
2. Transport open/close.
3. Firmware banner/status/settings read.
4. Pause/abort commands по confirmed policy.
5. Disconnect/reconnect без job.

### Без пера/бумаги

6. Safe homing/origin confirmation.
7. Небольшие X/Y перемещения внутри центра workspace.
8. Pen mechanism test отдельно на безопасной позиции.
9. Local abort/emergency reset.
10. Backend disconnect во время safe test.

### На расходном материале

11. Один короткий NC.
12. Несколько strokes.
13. Tool change pause.
14. Page change pause.
15. Полный representative page.
16. Intentional GRBL error/alarm simulation, если безопасно.
17. Agent restart/reconciliation без автоматического resume.

Для каждого теста сохранить agent/backend/profile/NC versions и checksums, фактический результат, error/recovery и reviewer. Не тестировать опасные out-of-bounds команды на реальном устройстве — их блокировку доказывают validator/simulator tests.

## 33. Наблюдаемость

Backend metrics:

- devices online/offline;
- heartbeat age;
- assignment states/lease expiries;
- event lag;
- reconciliation count;
- execution duration/failures by code;
- artifact validation failures;
- credential failures/rate limits.

Agent local metrics/log summary:

- backend connectivity;
- GRBL connectivity/state;
- current operation;
- ack latency/timeouts;
- reconnects;
- local journal pending events;
- cache size.

Не использовать document text, customer IDs и full NC как metric labels.

Alerts этапа 10 должны опираться на эти metrics; на этапе 9 достаточно предоставить безопасные health/status endpoints/commands и structured logs.

## 34. Производительность и limits

Измерь:

- claim/heartbeat/event latency;
- artifact download throughput;
- checksum/parse time;
- line streaming/ack rate;
- local memory/cache usage;
- event volume;
- journal write overhead.

Limits:

- один active assignment/device;
- один active physical run для первого plotter;
- bounded event payload/queue;
- bounded local cache;
- bounded GRBL line/input buffers;
- progress events throttled/coalesced;
- heartbeat не создаёт неограниченную audit history.

Не оптимизируй WebSocket/binary protocol до измеренной необходимости.

## 35. Поэтапный rollout

Не внедряй этап 9 одним переключением.

### 9A. Protocol и simulator

- backend device/enrollment/assignment API;
- agent state/journal;
- GRBL simulator;
- artifact validation;
- lease/fencing/reconciliation;
- никакого реального transport.

Критерий: fault suites и restart scenarios проходят без физического устройства.

### 9B. Read-only hardware probe

- реальный transport open/close;
- firmware banner/status/settings read;
- profile comparison;
- никаких motion/pen commands.

Критерий: identity/settings стабильны, mismatch блокируется.

### 9C. Dry-run без пера

- verified small NC;
- минимальные движения в центре workspace;
- local start/pause/abort;
- backend disconnect/reconciliation;
- operator присутствует постоянно.

Критерий: неизвестное состояние никогда не вызывает auto-resume или reassignment.

### 9D. Расходный материал

- короткие strokes;
- pen control;
- один tool change;
- один page change;
- намеренные безопасные error/abort scenarios.

Критерий: фактический результат совпадает с manifest/sequence, recovery задокументирован.

### 9E. Ограниченный production pilot

- только один device;
- только утверждённые media/profile;
- operator confirmation для каждого artifact;
- усиленное логирование/наблюдение без sensitive data;
- feature flag позволяет немедленно вернуть ручной запуск этапа 7.

Критерий: несколько representative заказов завершены без reconciliation defect и duplicate execution. Только после этого agent flow становится основным.

## 36. Документация

После реализации обнови:

- `docs/architecture/plotter.md`;
- `docs/architecture/modules.md`;
- `docs/architecture/database.md`;
- `docs/architecture/events.md`;
- `docs/business/production-queue.md`;
- `docs/development/environment.md`;
- `docs/development/testing.md`;
- `docs/development/implementation-status.md`;
- protocol specification `/agent/v1`;
- agent installation/update/rotation guide;
- Windows operator runbook;
- GRBL transport/streaming ADR;
- lease/reconciliation ADR;
- hardware acceptance report;
- incident runbooks: offline, alarm, checksum mismatch, abort, lost completion.

Документация должна отделять backend Railway env от local agent env и hardware settings.

## 37. Проверка перед завершением

Backend:

```text
npm run lint
npm run format:check
npm test
npm run test:e2e
npm run build
npm run prisma:generate
npm run prisma:migrate:deploy
```

Agent:

```text
npm run lint
npm run format:check
npm test
npm run build
```

Общее:

```text
git diff --check
```

Дополнительно:

- backend/agent protocol contract suite;
- PostgreSQL lease/event concurrency suite;
- preassigned-device, arm TTL и dual-confirmation suite;
- execution-lock tests: lease expiry после start не освобождает job;
- GRBL simulator fault suite;
- agent restart/journal recovery suite;
- lost terminal response/completion-receipt retry suite;
- credential rotation/revocation tests;
- artifact/path/TLS security tests;
- migration from clean database;
- secret scan backend и agent release;
- Windows hardware acceptance checklist.

Не объявляй этап production-ready, если transport/firmware не подтверждены, agent автоматически продолжает после неизвестного состояния, backend может переназначить active physical job или существует raw remote command endpoint.

## Критерии завершения

Этап завершён, только если:

1. Local agent является отдельным минимальным process и подключается к backend исходящим HTTPS соединением.
2. Device enrollment, credential rotation/revocation и secret storage безопасны.
3. Assignment заранее назначается конкретному device; agent не выбирает общую очередь.
4. Claim использует lease + fencing epoch и защищён от конкуренции.
5. Физический запуск требует действующего backend `ARMED` authorization и отдельного локального подтверждения оператора.
6. После начала движения execution lock не снимается простым expiry lease и запрещает автоматическое переназначение.
7. Agent скачивает только scoped artifacts и проверяет manifest/profile/checksums.
8. Agent повторно строго валидирует NC перед выполнением.
9. Реализован один подтверждённый GRBL transport, а не набор неподтверждённых adapters.
10. Protocol engine корректно обрабатывает `ok/error/alarm/status`, fragmentation и backpressure.
11. Физическое завершение подтверждается после acknowledgements и `Idle`, не после `write()`.
12. Tool/page changes требуют локального подтверждения.
13. Local pause/abort/emergency flow работает без backend.
14. Restart/disconnect/lease expiry не вызывает автоматический duplicate/resume и приводит к reconciliation.
15. Backend events идемпотентны, sequenced и меняют production state только допустимо.
16. Agent хранит terminal journal до durable completion receipt backend.
17. Нет remote shell/raw G-code endpoint и arbitrary URL execution.
18. Rollout 9A–9E и simulator, protocol, concurrency, security, restart и hardware acceptance tests проходят.
19. Backend и local agent env полностью документированы для финального checklist.
20. Документация/runbooks соответствуют реальному устройству.

## Формат итогового отчёта

После реализации сообщи только:

- какие backend/agent модули, migrations и dependencies добавлены;
- какой transport и GRBL streaming mode подтверждены;
- как устроены credential, lease/fencing и local journal;
- результаты simulator, restart, security и hardware tests;
- какие env заполняются на Railway и на ноутбуке;
- что осталось заблокировано;
- какие задачи переходят в финальный этап 10.

После этого остановись и не начинай эксплуатационный этап без явного разрешения.

## Официальные источники

- [GRBL repository and interface documentation](https://github.com/gnea/grbl)
- [Telegram Bot API](https://core.telegram.org/bots/api)
- [OWASP REST Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)
- [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
