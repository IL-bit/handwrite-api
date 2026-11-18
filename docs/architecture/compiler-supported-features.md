# Поддерживаемые возможности Compiler v1

## Контракт

Compiler v1 создаёт только проверяемые intermediate artifacts и SVG preview. Production NC, G-code и команды плоттеру отсутствуют.

| Элемент                                        | Поведение                                                                            | Код                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Обычный текст                                  | Поддержан, Unicode NFC                                                               | —                                                     |
| Кириллица, латиница, цифры, базовая пунктуация | Поддержаны versioned SFF assets Inter/Montserrat                                     | Контурная геометрия требует hardware acceptance       |
| Абзац и пустой абзац                           | Поддержаны                                                                           | —                                                     |
| Heading/Title paragraph style                  | Категория `HEADINGS`                                                                 | —                                                     |
| Bold, italic, underline, color                 | Геометрия не меняется; категория `EMPHASIS` и warning                                | `FORMATTING_MAPPED_TO_CATEGORY_ONLY`                  |
| Tab                                            | Четыре пробела                                                                       | —                                                     |
| Non-breaking space                             | Обычный пробел                                                                       | —                                                     |
| Soft hyphen                                    | Удаляется до layout                                                                  | —                                                     |
| Line break                                     | Поддержан                                                                            | —                                                     |
| Explicit page break                            | Поддержан                                                                            | —                                                     |
| Left alignment и word wrapping                 | Поддержаны; иное alignment блокируется                                               | `UNSUPPORTED_PARAGRAPH_ALIGNMENT`                     |
| A4 portrait/landscape                          | Поддержан                                                                            | —                                                     |
| Носитель A5 / тетрадь                          | Страница 135 × 190 мм (портрет), поля Word игнорируются, отступы абзацев сохраняются | —                                                     |
| A3 portrait/landscape                          | Только с consent текущего analysis                                                   | `A3_CONSENT_REQUIRED`                                 |
| Иной размер бумаги                             | Блокирующая ошибка                                                                   | `UNSUPPORTED_PAPER_SIZE`                              |
| Отсутствующий glyph                            | Блокирующая ошибка, fallback отсутствует                                             | `MISSING_GLYPH`                                       |
| Таблица                                        | Блокирующая ошибка                                                                   | `UNSUPPORTED_TABLE`                                   |
| Изображение/VML                                | Блокирующая ошибка                                                                   | `UNSUPPORTED_IMAGE`                                   |
| Text box                                       | Блокирующая ошибка                                                                   | `UNSUPPORTED_TEXT_BOX`                                |
| OLE/embedded object                            | Блокирующая ошибка                                                                   | `UNSUPPORTED_EMBEDDED_OBJECT`                         |
| Equation/MathML                                | Блокирующая ошибка                                                                   | `UNSUPPORTED_EQUATION`                                |
| Tracked changes                                | Блокирующая ошибка                                                                   | `UNSUPPORTED_TRACKED_CHANGES`                         |
| Word fields/content controls                   | Блокирующая ошибка                                                                   | `UNSUPPORTED_FIELD` или `UNSUPPORTED_CONTENT_CONTROL` |
| Несколько sections                             | Пока блокирующая ошибка                                                              | `UNSUPPORTED_MULTIPLE_SECTIONS`                       |
| Macro/external relationship/DTD                | Отклоняется существующим DOCX validator                                              | `DOCX_UNSAFE_XML` или `DOCX_EXTERNAL_RELATIONSHIP`    |

## Геометрия

Координаты хранятся в миллиметрах, origin — левый верхний угол страницы, Y направлен вниз. Внутренние вычисления не округляются; округление применяется только при SVG serialization с precision из configuration v1. Drawable polyline имеет не менее двух различных finite points и остаётся внутри printable bounds.
