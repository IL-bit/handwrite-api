# Контракты Handwriting Engine

## Python CLI

```text
worker.py health
worker.py generate-template --reference ID --output template.pdf
worker.py process --input submission.pdf --reference ID \
  --output-sff font.sff.json --output-preview preview.png \
  --output-report report.json
```

stdout содержит ровно один JSON-объект. Диагностика не должна содержать персональные данные. Exit code `0` используется для `OK`, `NEEDS_CORRECTION` и `WAITING_FOR_USER_APPROVAL`; инфраструктурная или входная fatal-ошибка возвращает non-zero и typed `errorCode`.

## TypeScript contract

`HandwritingProcessingEngine.process(storageKey, profileId)` возвращает только:

- `NEEDS_CORRECTION` с реальными page/glyph problems;
- `WAITING_FOR_USER_APPROVAL` с валидным `HandwritingAsset`, PNG и отчётом.

Неизвестный status, слишком большой artifact и invalid JSON завершаются fail-closed.

`HandwritingFontProvider.getActive(fontId)` возвращает ID asset, profile ID, version, checksum и parsed SFF. Compiler не зависит от OpenCV, PDF или Python.

## Telegram state

`AWAITING_UPLOAD → PENDING → PROCESSING → NEEDS_SAMPLES | AWAITING_CONFIRMATION → COMPLETED`.

`FAILED` используется после исчерпания инфраструктурных retries. Операторский TTF/JSON flow остаётся fallback, но не является клиентским happy path.
