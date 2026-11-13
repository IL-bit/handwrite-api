# Handwriting processing engine

Deterministic Python worker used by the NestJS background job. It generates a
personal PDF template and converts a completed scan into the compiler's stroke
font JSON. It does not expose a public API and does not call external services.

```bash
python -m venv .venv
.venv/Scripts/pip install -r handwriting-engine/requirements.txt
python handwriting-engine/worker.py health
```

The worker needs a font with Cyrillic and Kyrgyz glyphs. On Railway install
`fonts-dejavu-core`, or set `HANDWRITING_TEMPLATE_FONT_PATH` to a private,
licensed TTF available inside the deployment image.
