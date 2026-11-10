# Утверждённые правила платежей

Обновлено: 2026-11-10.

Владелец пока не утвердил production-реквизиты, exchange-rate provider, max age/fallback, USDT rounding, evidence/TXID uniqueness, недоплату/переплату/refund, reissue limits и retention source/receipt.

До утверждения действуют только безопасные технические ограничения:

- payment window по умолчанию — 600 секунд server-side;
- своевременный валидный `UNDER_REVIEW` приостанавливает expiry;
- bank flow выключен без server-side card details и явных PDF size/retention;
- USDT issuance и submission выключены полностью;
- source cleanup после initial expiry и refund выключены;
- production jobs при подтверждении оплаты не создаются.

Эти ограничения не являются утверждением коммерческих правил. После решения владельца документ должен получить дату, автора решения и точные versioned параметры.
