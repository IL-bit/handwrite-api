# System handwriting assets

The checked-in SFF JSON files are deterministic polyline conversions of the
official Regular font outlines. They follow simplified glyph contours; they are
not centerline or natural handwriting fonts. Production uses only these JSON
files and performs no network download or TTF conversion.

| Asset                 | Upstream release | Source                                                                                                | Source TTF SHA-256                                                 |
| --------------------- | ---------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `inter.sff.json`      | Inter 4.1        | <https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip> (`extras/ttf/Inter-Regular.ttf`) | `40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82` |
| `montserrat.sff.json` | Montserrat 7.222 | <https://raw.githubusercontent.com/JulietaUla/Montserrat/v7.222/fonts/ttf/Montserrat-Regular.ttf>     | `6eabd0fb8e3066b6155bac338ef5a6c35b9963ab3f39be7c67edc4a99d870699` |

Canonical SFF checksums (release `sff.2`: 176 glyphs, adds `{ } | ~ ^ $` and the backtick):

- Inter: `2ce7569e0733a9ed9c7595a117c381415cee3ccde438b932ffa732388a459853`
- Montserrat: `b9017f8a0d960666fedeccc4335b8bd8d1281afe1e9272622858b00021bc9013`

Both upstream fonts are distributed under the SIL Open Font License 1.1. The
license text is in [`OFL-1.1.txt`](./OFL-1.1.txt). Copyright notices:

- Copyright (c) 2016 The Inter Project Authors (<https://github.com/rsms/inter>)
- Copyright 2011 The Montserrat Project Authors (<https://github.com/JulietaUla/Montserrat>)

To reproduce the assets, install the pinned development tool and run:

```text
python -m pip install fonttools==4.60.2
python scripts/generate-system-font-asset.py --font handwriting-engine/fonts/Inter-Regular.ttf --output src/modules/compiler/handwriting/assets/inter.sff.json --expected-sha256 40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82
python scripts/generate-system-font-asset.py --font Montserrat-Regular.ttf --output src/modules/compiler/handwriting/assets/montserrat.sff.json --expected-sha256 6eabd0fb8e3066b6155bac338ef5a6c35b9963ab3f39be7c67edc4a99d870699
```
