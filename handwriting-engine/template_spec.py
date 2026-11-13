"""Versioned source of truth for the handwriting PDF grid."""

from __future__ import annotations

from dataclasses import dataclass

TEMPLATE_VERSION = "HW-SFF-3.1"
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


def pages() -> tuple[TemplatePage, ...]:
    result: list[TemplatePage] = []
    page_number = 1
    for title, characters in CHARACTER_GROUPS:
        for offset in range(0, len(characters), 30):
            chunk = characters[offset : offset + 30]
            suffix = "" if len(characters) <= 30 else f" · {offset // 30 + 1}"
            result.append(TemplatePage(page_number, title + suffix, _cells_for(chunk)))
            page_number += 1
    return tuple(result)


def assert_spec() -> None:
    characters = all_characters()
    if len(characters) != len(set(characters)):
        raise RuntimeError("Template contains duplicate characters")
    for page in pages():
        for cell in page.cells:
            if cell.x_mm < 0 or cell.y_mm < 0:
                raise RuntimeError("Template cell is outside page")
            if cell.x_mm + cell.width_mm > PAGE_WIDTH_MM:
                raise RuntimeError("Template cell exceeds page width")
            if cell.y_mm + cell.height_mm > PAGE_HEIGHT_MM - 12:
                raise RuntimeError("Template cell exceeds page height")


assert_spec()

