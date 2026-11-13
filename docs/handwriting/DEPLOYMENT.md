# Развёртывание Handwriting Engine

## Railway

Корневой `Dockerfile` устанавливает Node 24, Python 3.12+, DejaVu Sans и зависимости worker-а в `/opt/handwrite-venv`. Railway должен собирать сервис через Dockerfile. Миграции Prisma выполняются release-командой до переключения трафика; приложение не должно запускать destructive migration само.

Обязательные переменные:

```env
HANDWRITING_ENGINE_ENABLED=true
HANDWRITING_PYTHON_PATH=/opt/handwrite-venv/bin/python
HANDWRITING_ENGINE_SCRIPT_PATH=/app/handwriting-engine/worker.py
HANDWRITING_TEMPLATE_FONT_PATH=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
HANDWRITING_MAX_PDF_SIZE_BYTES=20000000
HANDWRITING_PROCESSING_TIMEOUT_MS=600000
HANDWRITING_TEMP_DIRECTORY=/tmp
```

Production также требует S3-compatible private storage. Локальная файловая система используется только как очищаемый workspace одной задачи.

## Ресурсы

Один worker обрабатывает одну заявку за раз. Начальная рекомендация: не менее 2 vCPU, 2 GB RAM и 1 GB временного диска. Масштабировать сначала числом NestJS replicas с DB claim; отдельный Python HTTP-сервис вводить только после измерений.

## Лицензии

- NumPy/SciPy/scikit-image — BSD-семейство;
- OpenCV Python — Apache-2.0;
- Pillow — MIT-CMU;
- ReportLab — BSD;
- pypdfium2 — Apache-2.0/BSD-3-Clause, PDFium и bundled dependency notices должны поставляться вместе с образом;
- DejaVu Fonts — permissive font license, файл нельзя заменять неизвестным пользовательским шрифтом.

PyMuPDF сознательно не используется из-за AGPL/commercial licensing. Перед release сохранить dependency notices/SBOM из фактически собранного image и повторить legal review при обновлении pin-версий.

## Проверка release

```bash
/opt/handwrite-venv/bin/python handwriting-engine/worker.py health
/opt/handwrite-venv/bin/python -m unittest discover -s handwriting-engine/tests -v
npm run build
npm run lint
npm test
```

После этого проверить реальный распечатанный шаблон, фото с телефона, preview и dry-run compiler. Автоматическая обработка не отменяет аппаратную acceptance-проверку плоттера.
