"""Versioned source of truth for the handwriting PDF grid."""

from __future__ import annotations

from dataclasses import dataclass

TEMPLATE_VERSION = "HW-SFF-4.0"
# Templates already sent to clients before «пропись» was added: same print
# pages, no cursive pages. The worker recognises them by their page count.
LEGACY_TEMPLATE_VERSION = "HW-SFF-3.1"
PAGE_WIDTH_MM = 210.0
PAGE_HEIGHT_MM = 297.0
MARKER_SIZE_MM = 6.0
MARKER_MARGIN_MM = 8.0

CHARACTER_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("Заглавные русские буквы", tuple("АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ")),
    ("Строчные русские буквы", tuple("абвгдеёжзийклмнопрстуфхцчшщъыьэюя")),
    ("Заглавные латинские буквы", tuple("ABCDEFGHIJKLMNOPQRSTUVWXYZ")),
    ("Строчные латинские буквы", tuple("abcdefghijklmnopqrstuvwxyz")),
    ("Кыргызские символы", tuple("ҢңӨөҮү")),
    ("Цифры", tuple("0123456789")),
    ("Знаки препинания", (".", ",", "!", "?", ":", ";", "-", "—", "(", ")", "[", "]", "«", "»", '"', "'", "№")),
    ("Математические символы", ("+", "−", "=", "×", "÷", "%", "√", "<", ">", "≤", "≥")),
    ("Дополнительные символы", ("@", "#", "&", "/", "\\", "*", "_")),
)

# «Пропись»: Russian + Kyrgyz letters written joined, one sample each.
CURSIVE_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("Пропись: строчные буквы", tuple("абвгдеёжзийклмнопрстуфхцчшщъыьэюяңөү")),
    ("Пропись: заглавные буквы", tuple("АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯҢӨҮ")),
)

# Cursive cell: wide enough for the entry and exit strokes. The baseline and
# the crop insets are the same as in a print cell, so both forms of a letter
# share one frame (same scale and baseline).
CURSIVE_CELL_WIDTH_MM = 56.0
CURSIVE_COLUMNS = 3
CURSIVE_ROWS = 6
# Entry/exit marks on the baseline, measured from the cell's left/right edge.
CURSIVE_MARK_INSET_MM = 4.0

CONTROL_SENTENCES = (
    "Привет! Это образец моего нового почерка.",
    "Бүгүн аба ырайы жакшы. 1234567890",
)


@dataclass(frozen=True)
class Cell:
    character: str
    x_mm: float
    y_mm: float
    width_mm: float
    height_mm: float
    baseline_mm: float


@dataclass(frozen=True)
class TemplatePage:
    page_number: int
    title: str
    cells: tuple[Cell, ...]
    cursive: bool = False


def all_characters() -> tuple[str, ...]:
    return tuple(character for _, group in CHARACTER_GROUPS for character in group)


def _cells_for(characters: tuple[str, ...]) -> tuple[Cell, ...]:
    columns = 5
    cell_width = 34.0
    cell_height = 33.0
    gap_x = 3.0
    gap_y = 4.0
    left = 13.0
    top = 42.0
    cells: list[Cell] = []
    for index, character in enumerate(characters):
        column = index % columns
        row = index // columns
        x = left + column * (cell_width + gap_x)
        y = top + row * (cell_height + gap_y)
        cells.append(Cell(character, x, y, cell_width, cell_height, 24.0))
    return tuple(cells)


def all_cursive_characters() -> tuple[str, ...]:
    return tuple(character for _, group in CURSIVE_GROUPS for character in group)


def _cursive_cells_for(characters: tuple[str, ...]) -> tuple[Cell, ...]:
    cell_height = 33.0
    gap_x = 3.0
    gap_y = 4.0
    left = (210.0 - CURSIVE_COLUMNS * CURSIVE_CELL_WIDTH_MM - (CURSIVE_COLUMNS - 1) * gap_x) / 2
    top = 42.0
    cells: list[Cell] = []
    for index, character in enumerate(characters):
        column = index % CURSIVE_COLUMNS
        row = index // CURSIVE_COLUMNS
        x = left + column * (CURSIVE_CELL_WIDTH_MM + gap_x)
        y = top + row * (cell_height + gap_y)
        cells.append(Cell(character, x, y, CURSIVE_CELL_WIDTH_MM, cell_height, 24.0))
    return tuple(cells)


def pages(version: str = TEMPLATE_VERSION) -> tuple[TemplatePage, ...]:
    """Cell pages of a template version (without the instruction and control pages)."""
    if version not in (TEMPLATE_VERSION, LEGACY_TEMPLATE_VERSION):
        raise RuntimeError(f"Unknown template version {version}")
    result: list[TemplatePage] = []
    page_number = 1
    for title, characters in CHARACTER_GROUPS:
        for offset in range(0, len(characters), 30):
            chunk = characters[offset : offset + 30]
            suffix = "" if len(characters) <= 30 else f" · {offset // 30 + 1}"
            result.append(TemplatePage(page_number, title + suffix, _cells_for(chunk)))
            page_number += 1
    if version == LEGACY_TEMPLATE_VERSION:
        return tuple(result)
    per_page = CURSIVE_COLUMNS * CURSIVE_ROWS
    for title, characters in CURSIVE_GROUPS:
        for offset in range(0, len(characters), per_page):
            chunk = characters[offset : offset + per_page]
            suffix = "" if len(characters) <= per_page else f" · {offset // per_page + 1}"
            result.append(TemplatePage(page_number, title + suffix, _cursive_cells_for(chunk), cursive=True))
            page_number += 1
    return tuple(result)


def template_page_count(version: str = TEMPLATE_VERSION) -> int:
    """Instruction page + cell pages + control page."""
    return len(pages(version)) + 2


def version_for_page_count(page_count: int) -> str | None:
    for version in (TEMPLATE_VERSION, LEGACY_TEMPLATE_VERSION):
        if template_page_count(version) == page_count:
            return version
    return None


def assert_spec() -> None:
    characters = all_characters()
    if len(characters) != len(set(characters)):
        raise RuntimeError("Template contains duplicate characters")
    cursive = all_cursive_characters()
    if len(cursive) != len(set(cursive)) or not set(cursive) <= set(characters):
        raise RuntimeError("Cursive letters must be unique print characters")
    if template_page_count(TEMPLATE_VERSION) == template_page_count(LEGACY_TEMPLATE_VERSION):
        raise RuntimeError("Template versions must differ in page count")
    for page in pages():
        for cell in page.cells:
            if cell.x_mm < 0 or cell.y_mm < 0:
                raise RuntimeError("Template cell is outside page")
            if cell.x_mm + cell.width_mm > PAGE_WIDTH_MM:
                raise RuntimeError("Template cell exceeds page width")
            if cell.y_mm + cell.height_mm > PAGE_HEIGHT_MM - 12:
                raise RuntimeError("Template cell exceeds page height")


assert_spec()

