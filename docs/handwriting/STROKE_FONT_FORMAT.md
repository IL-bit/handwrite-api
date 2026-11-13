# Stroke Font Format (SFF)

SFF v1 совпадает с валидируемым `HandwritingAsset`, который уже использует compiler.

```json
{
  "schemaVersion": 1,
  "unitsPerEm": 1000,
  "ascent": 850,
  "descent": 150,
  "defaultAdvance": 650,
  "glyphs": [
    {
      "unicodeSequence": "А",
      "advanceWidth": 720,
      "boundingBox": { "minX": 80, "minY": 50, "maxX": 650, "maxY": 930 },
      "variants": [
        {
          "id": "default",
          "strokes": [
            {
              "closed": false,
              "points": [
                { "x": 90, "y": 900 },
                { "x": 350, "y": 80 }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```

Координаты нормализованы в `unitsPerEm`, Y направлен сверху вниз — это соответствует текущему `HandwritingEngine`. `advanceWidth` сохраняет индивидуальную ширину, `boundingBox` используется для проверки и будущего layout. `variants` уже допускает несколько форм одного glyph, но MVP создаёт одну.

`closed=false` означает, что optimizer может развернуть stroke. Между strokes compiler обязан поднять ручку. SFF хранится в versioned `HandwritingAsset`; checksum входит в compilation snapshot, поэтому старый заказ не переключается на новую версию незаметно.

SFF — не TTF и не изображение. Только прошедшие schema/geometry validation полилинии допускаются к compiler.
