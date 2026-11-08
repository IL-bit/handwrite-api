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
