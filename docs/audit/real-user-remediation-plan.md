# HandWrite KGZ — техническое задание на исправление результатов аудита

## 1. Цель

Сделать основной заказ достижимым на чистом развертывании, сохранить ручные настройки при рестарте, убрать slash/internal-ID зависимости из штатной работы, завершить payment/delivery/archive контракты и дать оператору наблюдаемое восстановление workers.

Решение остаётся модульным монолитом NestJS. Новые сервисы, очереди, зависимости и инфраструктура не нужны без отдельного обоснования.

## 2. Полный список findings

| ID      | Severity | Кратко                                         | Целевой результат                                     |
| ------- | -------- | ---------------------------------------------- | ----------------------------------------------------- |
| AUD-001 | P0       | clean bootstrap без media/tools                | чистая БД готова минимум к Standard order             |
| AUD-002 | P0       | restart перезаписывает admin pricing/catalog   | bootstrap add-only и release-aware                    |
| AUD-003 | P1       | USDT UI при disabled backend                   | capability скрыта или полностью реализована           |
| AUD-004 | P1       | delivery/notebook только slash + IDs           | весь admin flow доступен кнопками/wizard              |
| AUD-005 | P1       | archive создаётся до `COMPLETED`               | final archive отражает завершённый order              |
| AUD-006 | P2       | orphan outbox events                           | у каждого event один ясный consumer либо event удалён |
| AUD-007 | P1       | exhausted jobs не видны/не retryable           | admin diagnostics + safe retry/reconcile              |
| AUD-008 | P2       | нет admin support inbox                        | список open/waiting tickets в admin menu              |
| AUD-009 | P1       | readiness даёт green для неработающего сервиса | readiness отражает обязательный sales path            |
| AUD-010 | P2       | archive actions только slash                   | button-based archive cards/actions                    |

## 3. Зависимости

```text
AUD-001 ─┬─→ runtime JOURNEY-01/02/03
AUD-002 ─┘
AUD-009 ───→ безопасный deploy AUD-001/AUD-002

AUD-003 ───→ payment journey
AUD-004 ───→ notebook + final delivery
AUD-004 ─→ AUD-005 ─→ final archive
AUD-006 ─┬→ AUD-005 contract cleanup
AUD-007 ─┘→ recovery for all workers

AUD-008 independent after core path
AUD-010 depends on archive contract from AUD-005
```

## 4. Волны исправления

1. **Wave 0 — безопасная staging база:** ротированные credentials только через Railway Variables, snapshot, verify target, deploy current commit, capture current catalog/pricing/outbox state.
2. **Wave 1 — P0 catalog correctness:** AUD-001 и AUD-002. До завершения не тестировать деньги и полный order.
3. **Wave 2 — честная capability/readiness:** AUD-003 и AUD-009.
4. **Wave 3 — основной completion path:** AUD-004 и AUD-005.
5. **Wave 4 — reliability/operations:** AUD-006 и AUD-007.
6. **Wave 5 — operator UX:** AUD-008 и AUD-010.
7. **Wave 6 — полная регрессия JOURNEY-01…10 на isolated Railway resources.**

## 5. P0 — немедленные блокеры

### AUD-001 — полный initial catalog

- Корневая причина: `CATALOG_BOOTSTRAP_MANIFEST` и reconcile не описывают tools/media и их явные цены.
- Минимальное решение:
  - после согласования владельцем добавить в manifest минимум один `SEPARATE_SHEETS` media и один физически доступный tool;
  - добавить стабильные business codes, display names, tool type/color и явные нулевые либо ненулевые prices для `MAIN_TEXT`;
  - seed делать idempotent по code, не по display name;
  - создавать pricing references по реальным generated IDs;
  - notebook, Express и drawing extras не должны блокировать Standard, если они не утверждены.
- Файлы: `src/modules/catalog/catalog-bootstrap.manifest.ts`, `catalog-bootstrap.service.ts`, `catalog-readiness.service.ts`; новые unit/integration tests рядом с существующими.
- Риск: высокий — catalog/pricing и деньги.
- Prisma migration: schema migration не требуется, если поля уже существуют. Нужен release-aware data backfill после snapshot.
- Backfill: только добавить отсутствующие manifest entities; существующие записи по code не переименовывать, не активировать и не менять без явного owner decision.
- Human check: новый пользователь видит реальный тариф, носитель и инструмент с понятной ценой.
- Automation:
  - clean DB test: migrations → bootstrap twice → counts/checksums unchanged;
  - readiness `ready=true` для Standard;
  - price `0` считается настроенной;
  - no duplicate code/version.
- Acceptance: на чистой БД JOURNEY-01 до загрузки DOCX проходит через public webhook без SQL/slash/internal IDs.

### AUD-002 — недеструктивный bootstrap

- Корневая причина: startup seed одновременно выполняет release migration и постоянный authoritative overwrite.
- Минимальное решение:
  - разделить семантику «первичная установка/новый manifest release» и «проверка readiness»;
  - `SystemMetadata` использовать как applied-release marker; уже применённый release не меняет catalog/pricing;
  - для существующей сущности bootstrap делает no-op; не пишет `isActive=true`;
  - существующую tariff version не закрывать из-за отличия от manifest;
  - defaults добавлять через `existingValue ?? defaultValue`, не заменять целые maps;
  - новую pricing version публиковать автоматически только для действительно чистой базы; на dirty DB сформировать draft/issue и попросить admin review.
- Файлы: `catalog-bootstrap.service.ts`, `catalog-bootstrap.manifest.ts`, `pricing-configuration.service.ts`, bootstrap tests.
- Риск: критический — цены и пользовательские настройки.
- Data migration/backfill:
  1. snapshot DB;
  2. найти `CATALOG_BOOTSTRAP_PRICING_PUBLISHED` audit events;
  3. сравнить предыдущую retired version и текущую published;
  4. сформировать отчёт изменений;
  5. только после owner approval создать новую published version, восстановив intended manual values;
  6. не удалять старые versions/audit rows.
- Human check: admin меняет цену, отключает tariff, рестартует backend — значения неизменны.
- Automation: clean/dirty fixtures, two consecutive restarts, custom tariff, inactive tariff, draft-only price, arbitrary media code, missing asset; snapshots before/after.
- Acceptance: повторный bootstrap даёт `changed=false`; ручные values/checksums/activation остаются неизменными.

## 6. P1 — основные сценарии

### AUD-003 — честный USDT capability

- Корневая причина: UI capability определяется wallet env, а обязательные backend ports зарегистрированы disabled/null.
- Минимальное решение до утверждения финансовой политики: скрывать USDT, если settlement/evidence capability не полностью зарегистрирована. Wallet alone недостаточен.
- Полная реализация допускается только после owner values: источник курса, направление `KGS/USDT`, max age, rounding, подтверждение chain/evidence, manual review rules.
- Файлы: `invoices.module.ts`, `payments.module.ts`, `bot.service.ts`, exchange-rate port/adapter, config validation.
- Риск: высокий — деньги.
- Migration: не нужна. Draft USDT invoices в staging/prod найти и перевести в безопасный отменённый/expired state только утверждённой командой.
- Human check: если policy отсутствует, кнопки нет; если policy включена, сумма, курс, expiry и hash flow воспроизводимы.
- Automation: capability matrix (wallet/policy/rate/evidence), stale rate, duplicate hash, rounding, expired invoice.
- Acceptance: ни одна показанная payment method не заканчивается configuration error.

### AUD-004 — button-based delivery и notebook intake

- Корневая причина: application services существуют, но Bot admin UI выводит только raw list; mutation handlers оставлены slash-only.
- Минимальное решение:
  - карточки delivery по public order number, типу и понятному локализованному статусу;
  - buttons: `Предложить время`, `Принять тетрадь`, `Подтвердить передачу`, `Обновить`;
  - persisted BotSession wizard для location/start/end/TTL; server-side expected version хранить в flowData, не просить у оператора;
  - intake description запросить текстом после explicit confirmation;
  - callbacks содержат internal ID скрыто и проходят admin guard + fresh version check;
  - slash handlers можно оставить как аварийные, но UI не должен от них зависеть.
- Файлы: `bot.service.ts`, `bot.constants.ts`, admin keyboard, `delivery-application.service.ts` при необходимости только для query methods.
- Риск: средний/высокий — FSM и physical handover.
- Migration: возможно расширение `BotSessionState`; если enum DB-native отсутствует (Prisma enum mapping), нужна migration. Предпочесть существующий generic admin input state, если читаемо.
- Human check: admin проходит notebook intake и final handover без видимого UUID/version/ISO/slash.
- Automation: stale callback, double click, concurrent client/admin response, expiry, ownership, restart wizard.
- Acceptance: JOURNEY-05 и шаги delivery JOURNEY-03 выполняются кнопками.

### AUD-005 — archive после order completion

- Корневая причина: archive consumer подписан на production completion и snapshot требует `READY`; delivery completion event orphan.
- Минимальное решение:
  - `delivery.confirmed.v1` сделать единственным trigger final archive;
  - `buildSnapshot()` требовать `COMPLETED` для final archive;
  - `production.completed.v1` не создавать final archive; при необходимости оставить отдельный явно названный production package, не смешивать его с final archive;
  - idempotency key привязать к final order version/delivery confirmation;
  - reconcile: `COMPLETED` without final archive создаёт ровно один job.
- Файлы: `archive-worker.service.ts`, `archive-application.service.ts`, `delivery-application.service.ts`, production event contract docs/tests.
- Риск: высокий — retention и юридически значимый состав артефакта.
- Migration/backfill: найти completed orders с archive snapshot status/version до completion; создать новую archive version, старую не удалять до retention/owner approval.
- Human check: manifest показывает `COMPLETED`, final delivery event и финальные checksums.
- Automation: duplicate delivery confirm, worker restart, completion event retry, completed-without-archive reconcile.
- Acceptance: Completion → Archive seam выполняется наблюдаемо; один active final archive на final version.

### AUD-007 — exhausted jobs и recovery

- Корневая причина: workers перестают выбирать attempts >= limit, но admin status не агрегирует эти состояния.
- Минимальное решение:
  - расширить существующий `showSystemStatus()` отдельными count/query для failed/exhausted jobs и outbox по типам;
  - показывать oldest age, safe public reference и lastErrorCode без PII;
  - добавить конкретные admin actions `Retry`/`Reconcile` только для idempotent jobs;
  - reset attempts/locks делать server-side после проверки текущего business state;
  - добавить reconcilers для required invariants: `PAID` without initial job, `READY` without delivery, `COMPLETED` without final archive, stuck `PROCESSING` lease.
- Файлы: `bot.service.ts`, соответствующие worker services; использовать существующие service methods, не создавать общий framework.
- Риск: средний — повторная обработка.
- Migration: не нужна, если attempts/error fields достаточны. Индексы добавлять только после `EXPLAIN` на staging.
- Human check: искусственно исчерпанный job виден и безопасно восстанавливается одной подтверждённой action.
- Automation: each worker max-attempt fixture, duplicate retry, restart, invalid terminal state.
- Acceptance: ни один terminal failed item не скрыт; retry не дублирует business artifact/notification.

### AUD-009 — readiness по реальной обязательной цепочке

- Корневая причина: infrastructure probe не связан с catalog/bootstrap и обязательными runtime capabilities.
- Минимальное решение:
  - сохранить `/health/live` process-only;
  - `/health/ready` добавить catalog Standard readiness и результат последнего bootstrap;
  - проверять наличие/исполняемость LibreOffice, если document intake включён;
  - проверять handwriting worker health только если эта capability объявлена enabled/обязательной;
  - проверять, что Telegram webhook transport сконфигурирован; внешний Telegram API ping не делать на каждый health request;
  - вернуть структурированные component codes без секретов;
  - hardcoded single migration заменить проверкой отсутствия unfinished/pending migrations либо документированным generated latest marker.
- Файлы: `health.controller.ts`, `health.module.ts`, catalog readiness, lightweight dependency health methods, deployment docs.
- Риск: средний — deploy может корректно стать stricter и потребовать настройку Railway timeout.
- Migration: нет.
- Human check: missing tool/media, missing `soffice` и bootstrap failure дают `503`; healthy isolated staging даёт `200`.
- Automation: component failure matrix; health response не содержит endpoints/keys.
- Acceptance: green Railway deployment означает возможность начать Standard order, а не только доступность DB/S3.

## 7. P2/P3 — UX и локальные дефекты

### AUD-006 — outbox contract cleanup

- Корневая причина: события записаны «на будущее» параллельно с реальными job mechanisms.
- Минимальное решение: для каждого orphan event либо назначить существующий consumer с конкретным side effect, либо удалить producer. Предпочтение — удалить лишний outbox write, если PaymentJob/CompilationJob уже является source of retry.
- Файлы: invoices/payments/compiler/delivery services, event docs/tests.
- Risk: medium; сначала подтвердить, что внешнего consumer нет.
- Backfill: старые orphan rows пометить processed отдельной audited maintenance-командой; не удалять напрямую.
- Acceptance: automated producer-consumer inventory не содержит неизвестных event types.

### AUD-008 — admin support inbox

- Корневая причина: реализованы ticket detail callbacks, но нет list entry point.
- Минимальное решение: добавить admin menu item и paginated list `WAITING_FOR_ADMIN` → open → closed, с public ticket number/order public number и кнопками reply/close.
- Файлы: admin keyboard, `bot.service.ts`, `support.service.ts` query.
- Risk: low; ownership/admin guard обязательны.
- Migration: нет.
- Acceptance: любой open ticket находится после restart без старого notification.

### AUD-010 — archive cards/actions

- Корневая причина: list и mutations не связаны Telegram UI.
- Минимальное решение: paginated archive cards по order public ID; buttons Download, Confirm after stream, Regenerate with reason wizard. Internal IDs только callback payload/server session.
- Файлы: `bot.service.ts`, archive query/API if needed.
- Risk: medium — stream confirmation и retention.
- Migration: использовать существующий session state либо минимальная enum migration.
- Acceptance: admin download/confirm/regenerate без slash и копирования ID; double click идемпотентен.

P3 findings в аудите отсутствуют.

## 8. Точные изменения по модулям

| Модуль/файл                                 | Изменение                                                                                              | IDs                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `catalog-bootstrap.manifest.ts`             | owner-approved initial tool/media + explicit prices                                                    | AUD-001                                     |
| `catalog-bootstrap.service.ts`              | add-only/release-aware reconcile; preserve active/version/rules                                        | AUD-001, AUD-002                            |
| `catalog-readiness.service.ts`              | не считать owner-approved custom value invalid только из-за отличия от seed; expose Standard readiness | AUD-002, AUD-009                            |
| `bot.service.ts`                            | capability-aware payments, delivery/archive/support UI, operational status                             | AUD-003, AUD-004, AUD-007, AUD-008, AUD-010 |
| `invoices.module.ts`, exchange-rate adapter | register approved implementation or report capability disabled                                         | AUD-003                                     |
| `payments.module.ts`                        | register approved evidence policy or disable capability                                                | AUD-003                                     |
| `delivery-application.service.ts`           | retain transaction/event; expose safe query data                                                       | AUD-004, AUD-005                            |
| `archive-worker.service.ts`                 | consume `delivery.confirmed.v1`; reconcile completed missing archive                                   | AUD-005                                     |
| `archive-application.service.ts`            | final snapshot requires `COMPLETED`                                                                    | AUD-005                                     |
| invoice/payment/compiler producers          | remove or route orphan events                                                                          | AUD-006                                     |
| all workers                                 | explicit exhausted diagnostics/retry                                                                   | AUD-007                                     |
| `health.controller.ts`                      | sales-path readiness components                                                                        | AUD-009                                     |
| docs/operations/deployment                  | updated runbooks and safe recovery                                                                     | all                                         |

## 9. Prisma migrations и backfill

Предварительно schema change не требуется для AUD-001/002/003/005/006/007/008/009. Не создавать migration «на всякий случай».

Migration допустима только если для UI wizard реально не хватает существующего `BotSessionState`. Перед добавлением проверить reuse `ADMIN_PRICING_INPUT`-подобной схемы без потери читаемости.

Обязательные data operations:

1. backup/snapshot isolated DB;
2. inventory current/retired pricing versions, catalog audit events и bootstrap metadata;
3. восстановление intended pricing только после owner sign-off;
4. seed missing tool/media add-only;
5. mark legacy orphan outbox processed audited maintenance command;
6. regenerate final archives for completed orders, сохраняя старые versions;
7. dry-run и counts before/after; transaction + rollback on mismatch.

## 10. FSM и интеграционные контракты

- Order FSM не расширять без необходимости.
- Delivery admin wizard хранит expected version в persisted session; stale version возвращает fresh card.
- Final archive invariant: `Order.COMPLETED` + confirmed final delivery + completed production + current compilation/source snapshot.
- Payment capability invariant: UI method shown iff issuance and evidence policies fully available.
- Catalog invariant: Standard readiness требует active tariff version, system font asset, media kind+price, MAIN_TEXT tool+price и published config.

## 11. Events, outbox и reconciliation

Целевая матрица:

| Event                                  | Решение                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| `invoice.issued.v1`                    | удалить, если expiry/notification полностью на PaymentJob; иначе назначить consumer |
| `payment.submitted.v1`                 | удалить при PaymentJob source-of-truth                                              |
| `payment.confirmed.v1`                 | оставить → production                                                               |
| `payment.rejected.v1`                  | удалить при PaymentJob source-of-truth                                              |
| `order.production-hold-released.v1`    | оставить → production                                                               |
| `compilation.completed.v1`             | удалить, если UI polling/job status достаточен; иначе concrete consumer             |
| `delivery.notebook-intake-required.v1` | оставить → delivery                                                                 |
| `delivery.ready.v1`                    | оставить → final delivery                                                           |
| `production.completed.v1`              | не использовать для final archive                                                   |
| `delivery.confirmed.v1`                | оставить → final archive                                                            |
| `delivery.notification-requested.v1`   | оставить → Telegram                                                                 |

Для каждого consumer: atomic business change + event, idempotency key, attempts/backoff, terminal visibility, restart test, duplicate test.

## 12. Telegram UI

- Не показывать UUID, DB enum, version, checksum, JSON и slash syntax в штатных экранах.
- Показывать public order/ticket/invoice numbers и локализованные statuses.
- Mutation: explicit confirmation, stale callback handling, back/home, cancel where safe.
- Admin delivery/archive/support lists: pagination, refresh, empty state.
- Никаких новых client-side state mechanisms; использовать текущую persisted `BotSession` модель.

## 13. Требования безопасности

- Все новые callbacks проходят admin guard/ownership server-side; callback ID не является authorization.
- Version и entity relationship перечитываются из DB перед mutation.
- Не логировать location/message/body, payment details, storage keys, receipts и handwriting files.
- Download только через existing owner/admin service; retention confirmation не ослаблять.
- Retry actions allowlist по job type; не принимать произвольный table/entity ID.
- Rate limits не считать защитой при нескольких replicas; пока сохранять documented single-replica constraint.

## 14. Проверки данных после migration/backfill

- ровно одна `PUBLISHED` pricing version;
- все published references указывают на существующие active entities;
- ручные inactive flags не изменены;
- нет overlapping active tariff versions;
- Standard readiness green;
- orphan outbox legacy rows обработаны с audit trail;
- `COMPLETED` orders имеют final archive, snapshot status/version совпадают;
- `PAID` без hold имеют ровно один initial production job;
- notebook jobs до intake имеют `mediaAvailable=false`, после intake — `true`;
- no duplicate notifications/jobs after reconcile.

## 15. Регрессионные real-user сценарии

После исправлений выполнить все JOURNEY-01…10 из исходного ТЗ, плюс:

1. Clean DB bootstrap twice.
2. Dirty DB: custom price, disabled tariff, arbitrary media code, missing asset, stuck jobs.
3. Restart after tariff selection, upload, analysis, quote, receipt, payment review, handwriting hold, production ready и delivery proposal.
4. Two users: foreign order/font/invoice/delivery/archive/support callbacks.
5. Duplicate webhook, double button, concurrent admin/client action.
6. Worker failure until max attempts, admin diagnosis, retry, exactly-once result.
7. Payment method matrix with USDT capability off/on.
8. Final archive generated only after completed delivery.

## 16. Acceptance по finding

| ID      | Критерий завершения                                                     |
| ------- | ----------------------------------------------------------------------- |
| AUD-001 | clean DB позволяет начать Standard order без ручной настройки           |
| AUD-002 | dirty DB values неизменны после двух restarts/bootstrap runs            |
| AUD-003 | показанный USDT flow полностью проходит; иначе кнопки нет               |
| AUD-004 | notebook intake и final handover выполнены кнопками                     |
| AUD-005 | archive snapshot соответствует `COMPLETED` final version                |
| AUD-006 | producer-consumer inventory без orphan events                           |
| AUD-007 | каждый exhausted class виден и безопасно retryable                      |
| AUD-008 | ticket находится из admin menu после restart                            |
| AUD-009 | readiness red для blocked catalog/dependency, green для working staging |
| AUD-010 | archive lifecycle проходит без slash/internal ID                        |

## 17. Команды проверки

```bash
npm run prisma:generate
npm run format:check
npm run lint
npm test
npm run test:integration
npm run test:e2e
npm run build
npm run security:secrets
npm run agent:build
npm run agent:lint
npm run agent:test
python -m unittest discover -s handwriting-engine/tests -p "test_*.py"
python handwriting-engine/worker.py health
soffice --version
```

Дополнительно внутри isolated Railway service: `npm run config:validate`, `npm run prisma:migrate:deploy`, `/health/ready`, storage reconciliation и scripted webhook journeys с DB/storage evidence.

## 18. Rollback и Railway deployment

1. Ротировать раскрытые PostgreSQL/S3 secrets; старые значения не использовать.
2. Перед data operation сделать Railway backup/snapshot и проверить target marker.
3. Deploy code с feature/capability disabled для USDT и physical gateway.
4. Выполнить migrations/backfill в pre-deploy с bounded timeout и dry-run report.
5. Если counts/invariants расходятся — rollback transaction и deploy; snapshot restore только по отдельному owner approval.
6. После green readiness выполнить smoke Standard order без реальных денег/движения плоттера.
7. Включать Telegram, bank payment, compiler, manual production, agent последовательно.
8. Не добавлять Dockerfile; сохранить текущую Railway no-Docker модель.

## 19. Значения владельца, которые нельзя угадывать

- approved default media names/kinds/prices;
- physically available default tool code/type/color и charges по категориям;
- должны ли три manifest-тарифа оставаться обязательными после ручного отключения;
- approved drawing matrix и право администратора её менять;
- USDT exchange source, convention, max age, rounding, evidence/review policy;
- bank payment test details;
- delivery location defaults, working hours, TTL/reminder/completion policy;
- licensed Cyrillic/Kyrgyz template font path;
- verified plotter profile/device credentials/hardware acceptance;
- staging bot/admin/user IDs и public webhook URL;
- retention decisions для legacy archives/outbox.

Эти значения передаются только через protected Railway Variables или утверждённый non-secret manifest; secrets не попадают в Git, отчёты и shell output.

## 20. Итоговый Definition of Done

- [ ] AUD-001…AUD-010 закрыты по acceptance criteria.
- [ ] Clean и dirty DB проверены с before/after evidence.
- [ ] Bootstrap дважды идемпотентен и не меняет admin values.
- [ ] Standard full order проходит `/start` → `COMPLETED` → final archive.
- [ ] Drawings, notebook, custom handwriting и Express пройдены.
- [ ] Payment methods честно отражают capability.
- [ ] Delivery/archive/support доступны без slash/internal IDs.
- [ ] Все outbox types имеют consumer или удалены.
- [ ] Exhausted workers видны и восстанавливаются без SQL.
- [ ] Restart, duplicate, concurrency и two-user security пройдены.
- [ ] Railway readiness соответствует реальной продаваемости.
- [ ] Baseline и real public-chain regression зелёные.
- [ ] Нет Dockerfile, новых необоснованных dependencies или архитектурного переписывания.
