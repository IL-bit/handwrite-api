# Ценообразование

## Модель

Pricing получает неизменяемый `PricingInput`: tariff version, page count, найденные категории/рисунки, выбранные инструменты, handwriting, media, deadline/load facts, promo и user facts. Результат — `PriceQuote` с детализацией и версией правил.

```text
pages
+ billable drawings by complexity
+ tools actually used
+ handwriting setup/coefficient
+ media
+ urgency surcharge
- discounts/promocode
= subtotal
-> minimum order rule
= total KGS
```

Порядок скидок, округления и minimum price должен быть утверждён до реализации. Ни одно неизвестное число не зашивается в код.

## Версионирование

Администратор редактирует draft конфигурации и публикует новую неизменяемую версию. Quote может истечь и быть пересчитан. Invoice копирует полный breakdown, inputs, версии и total в `priceSnapshot`; последующее изменение прайса на него не влияет.

## Срочность

Pricing не читает таблицы Production напрямую. `ProductionModule` предоставляет `CapacityEstimate`: earliest feasible completion, queued minutes, confidence и manual review flag. Если срок выполним только с перестановкой, pricing показывает доплату по утверждённому правилу. Если невыполним — счёт не выпускается без admin approval.

Не рекомендуется делать стоимость заказа самостоятельным фактором приоритета: клиент уже заплатил за утверждённый срок/класс сервиса, а высокая сумма не должна бесконечно вытеснять остальные заказы.

## Рисунки

Analyzer предлагает количество и сложность; администратор может скорректировать до invoice с обязательной причиной. После оплаты новая корректировка оформляется отдельным surcharge invoice и требует согласия клиента.

## Безопасность

Клиент передаёт только IDs выбора. Сервер сам загружает активные версии и заново вычисляет total. Любая сумма из callback/Telegram игнорируется. Promo проверяется по сроку, лимиту, user/order eligibility и применяется атомарно.

## Фактическая реализация этапа 4

Pipeline фиксирован schema version `1`: страницы, подтверждённые рисунки сверх allowance, инструменты только для подтверждённых категорий, коэффициент/создание почерка, носитель, скидки, minimum order, округление. Все money values в rules передаются decimal strings и вычисляются `Prisma.Decimal`; неизвестные JSON fields запрещены.

Компонент считается выключенным только при отсутствии соответствующего раздела rules. Если раздел включён, но для выбранного catalog ID нет правила, расчёт блокируется. Express всегда блокируется до ручной оценки capacity. Promo не реализован, поскольку правила и лимиты не утверждены.

Quote создаётся только для текущего `COMPLETED` analysis с явно сохранённым `contentCategories`, полным набором активных инструментов и подтверждёнными оценками всех embedded images. Analyzer сохраняет поддержанный структурный набор `MAIN_TEXT`, `HEADINGS` и `EMPHASIS`; `LABELS` и `DRAWINGS` не определяются автоматически до утверждения точных правил владельцем.

Утверждённые и отложенные правила перечислены в [approved-pricing-rules.md](approved-pricing-rules.md).
