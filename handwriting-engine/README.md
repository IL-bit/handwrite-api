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

## Pen strokes

A blank filled in on a tablet or phone keeps every stroke as a PDF ink
annotation. The worker reads those strokes instead of tracing the rendered
page: each letter is the exact path of the pen, in the order and direction
it was written, and the font is marked `"hand": {"source": "pen"}`. A paper
scan has no annotations and is traced as before.

HW-SFF-7.1 blanks (`HW-SFF-7.1` print, 6 pages; `HW-SFF-7.1-C` «пропись»,
7 pages) are the 7.0 cells plus a last page of unconnected words
(`WORD_LINES`), written on a 5 mm notebook grid. The page is optional: an
empty one is no problem. HW-SFF-7.0 blanks already sent are still processed.

From the same pen strokes the words of the control sentences and of the
words page are measured
(ink width and the gap after each word, in the font's em) and stored as
`hand.words`. The compiler lays those words out with the client's letters
and fits the room between letters and between words to them.

## Local test bench

Write text with a processed font through the production layout and
handwriting engine and save the page as PNG (nothing is stored):

```bash
python handwriting-engine/worker.py process --input filled.pdf --reference REF \
  --output-sff font.sff.json --output-preview preview.png --output-report report.json
npx tsc -p tsconfig.build.json
node scripts/dev/render-handwriting.mjs --sff font.sff.json --out page.png \
  --style cursive --size-pt 14 --text "Привет! Это образец моего почерка."
```

`--plain` turns the natural variation off; `--dump-strokes file.json` saves
the written strokes. The command also prints how many times the pen is
lifted per word.
