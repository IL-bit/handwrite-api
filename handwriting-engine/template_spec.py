"""Versioned source of truth for the handwriting PDF grid."""

from __future__ import annotations

from dataclasses import dataclass

TEMPLATE_VERSION = "HW-SFF-6.0"
# Templates already sent to clients keep their exact grid:
#  - HW-SFF-5.0: the same print pages, one «пропись» cell per letter;
#  - HW-SFF-4.0: one page per character group, «пропись», control page last;
#  - HW-SFF-3.1: the same print pages without «пропись».
CURSIVE_TEMPLATE_VERSION = "HW-SFF-4.0"
LEGACY_TEMPLATE_VERSION = "HW-SFF-3.1"
FLOW_TEMPLATE_VERSION = "HW-SFF-5.0"
TEMPLATE_VERSIONS = (TEMPLATE_VERSION, FLOW_TEMPLATE_VERSION, CURSIVE_TEMPLATE_VERSION, LEGACY_TEMPLATE_VERSION)
# Versions with all print characters in one flow and the control boxes on page 1.
FLOW_VERSIONS = (TEMPLATE_VERSION, FLOW_TEMPLATE_VERSION)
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
    # With these the template covers all printable ASCII, i.e. any source code.
    ("Символы для кода", ("{", "}", "|", "~", "^", "$", "`")),
)
# Trailing groups added in HW-SFF-5.0; older templates have no cells for them.
GROUPS_SINCE_5_0 = 1
CELLS_PER_PRINT_PAGE = 30

# «Пропись»: Russian + Kyrgyz letters written joined, one sample each.
CURSIVE_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("Пропись: строчные буквы", tuple("абвгдеёжзийклмнопрстуфхцчшщъыьэюяңөү")),
    ("Пропись: заглавные буквы", tuple("АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯҢӨҮ")),
)

# Joined forms of a letter (HW-SFF-6.0): the client writes each lowercase
# letter three times — at the start of a word (only a join to the right),
# inside a word (joins on both sides) and at the end (only from the left).
# Capitals start a word: a join to the right only; «Г», «П», «Т» are never
# joined in «пропись» and are written alone.
FORM_INITIAL = "initial"
FORM_MEDIAL = "medial"
FORM_FINAL = "final"
FORM_ALONE = "alone"
# HW-SFF-4.0/5.0 cells: entry at the left mark, the tail is the exit.
FORM_LEGACY = ""
LOWERCASE_FORMS = (FORM_INITIAL, FORM_MEDIAL, FORM_FINAL)
FORM_TITLES = {FORM_INITIAL: "начало слова", FORM_MEDIAL: "середина", FORM_FINAL: "конец слова"}
# Never at the start of a word: no initial form is asked for.
NO_INITIAL_FORM = frozenset("ъыь")
NON_CONNECTING_CAPITALS = frozenset("ГПТ")


def has_entry(form: str) -> bool:
    return form in (FORM_LEGACY, FORM_MEDIAL, FORM_FINAL)


def has_exit(form: str) -> bool:
    return form in (FORM_LEGACY, FORM_MEDIAL, FORM_INITIAL)


# Cursive cell: wide enough for the entry and exit strokes. The baseline and
# the crop insets are the same as in a print cell, so both forms of a letter
# share one frame (same scale and baseline).
CURSIVE_CELL_WIDTH_MM = 56.0
CURSIVE_COLUMNS = 3
CURSIVE_ROWS = 6
# HW-SFF-6.0: small cells, a mark on each side that has a join, 3.5 mm from
# the edge. 21 mm between the marks is a letter with short joins at the
# x-height of 7 mm — a joined letter stretched across a wide cell came out
# far too big. Two lowercase letters (3 forms each) or six capitals a row.
FORM_CELL_WIDTH_MM = 28.0
FORM_CELL_HEIGHT_MM = 30.0
# 21 mm under the cell top: 14 mm of the standard crop above the baseline
# for capitals and ascenders, 9 mm below for descender loops.
FORM_BASELINE_MM = 21.0
FORM_GAP_X_MM = 2.5
FORM_GAP_Y_MM = 3.0
FORM_COLUMNS = 6
FORM_ROWS = 7
FORM_MARK_INSET_MM = 3.5
# Entry/exit marks on the baseline, measured from the cell's left/right edge.
CURSIVE_MARK_INSET_MM = 4.0

CONTROL_SENTENCES = (
    "Привет! Это образец моего нового почерка.",
    "Бүгүн аба ырайы жакшы. 1234567890",
)
# Top of each control sentence (mm from the page top). HW-SFF-5.0 puts the
# boxes on page 1 under the instructions; older versions have a last page.
CONTROL_TOPS_MM = (112.0, 190.0)
LEGACY_CONTROL_TOPS_MM = (48.0, 136.0)
# The box under a sentence spans top+14 .. top+62 mm, guide lines at top+30/+42.
CONTROL_BOX_TOP_OFFSET_MM = 14.0
CONTROL_BOX_HEIGHT_MM = 48.0


@dataclass(frozen=True)
class Cell:
    character: str
    x_mm: float
    y_mm: float
    width_mm: float
    height_mm: float
    baseline_mm: float
    # «пропись» cells only: which joined form the client writes there
    form: str = FORM_LEGACY


@dataclass(frozen=True)
class TemplatePage:
    page_number: int
    title: str
    cells: tuple[Cell, ...]
    cursive: bool = False
    groups: tuple[str, ...] = ()


def _check_version(version: str) -> None:
    if version not in TEMPLATE_VERSIONS:
        raise RuntimeError(f"Unknown template version {version}")


def character_groups(version: str = TEMPLATE_VERSION) -> tuple[tuple[str, tuple[str, ...]], ...]:
    _check_version(version)
    if version in FLOW_VERSIONS:
        return CHARACTER_GROUPS
    return CHARACTER_GROUPS[: len(CHARACTER_GROUPS) - GROUPS_SINCE_5_0]


def all_characters(version: str = TEMPLATE_VERSION) -> tuple[str, ...]:
    return tuple(character for _, group in character_groups(version) for character in group)


def has_cursive(version: str = TEMPLATE_VERSION) -> bool:
    _check_version(version)
    return version != LEGACY_TEMPLATE_VERSION


def control_tops_mm(version: str = TEMPLATE_VERSION) -> tuple[float, ...]:
    _check_version(version)
    return CONTROL_TOPS_MM if version in FLOW_VERSIONS else LEGACY_CONTROL_TOPS_MM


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


def _form_cells(rows: list[tuple[tuple[str, str] | None, ...]]) -> tuple[Cell, ...]:
    """HW-SFF-6.0 cursive cells, one page; a None slot leaves its place empty."""
    left = (PAGE_WIDTH_MM - FORM_COLUMNS * FORM_CELL_WIDTH_MM - (FORM_COLUMNS - 1) * FORM_GAP_X_MM) / 2
    top = 42.0
    cells: list[Cell] = []
    for row_index, row in enumerate(rows):
        for column, slot in enumerate(row):
            if slot is None:
                continue
            character, form = slot
            x = left + column * (FORM_CELL_WIDTH_MM + FORM_GAP_X_MM)
            y = top + row_index * (FORM_CELL_HEIGHT_MM + FORM_GAP_Y_MM)
            cells.append(Cell(character, x, y, FORM_CELL_WIDTH_MM, FORM_CELL_HEIGHT_MM, FORM_BASELINE_MM, form))
    return tuple(cells)


def _form_pages(first_page: int) -> list[TemplatePage]:
    """HW-SFF-6.0: rows of two lowercase letters (start · middle · end of a
    word each), then the capitals six to a row, seven rows a page."""
    lowercase_title, lowercase = CURSIVE_GROUPS[0]
    capitals_title, capitals = CURSIVE_GROUPS[1]
    letter_forms = [
        tuple(
            None if form == FORM_INITIAL and letter in NO_INITIAL_FORM else (letter, form)
            for form in LOWERCASE_FORMS
        )
        for letter in lowercase
    ]
    per_row = FORM_COLUMNS // len(LOWERCASE_FORMS)
    rows: list[tuple[str, tuple[tuple[str, str] | None, ...]]] = [
        (lowercase_title, tuple(slot for forms in letter_forms[offset : offset + per_row] for slot in forms))
        for offset in range(0, len(letter_forms), per_row)
    ]
    capital_slots = [
        (letter, FORM_ALONE if letter in NON_CONNECTING_CAPITALS else FORM_INITIAL) for letter in capitals
    ]
    rows += [
        (capitals_title, tuple(capital_slots[offset : offset + FORM_COLUMNS]))
        for offset in range(0, len(capital_slots), FORM_COLUMNS)
    ]
    chunks = [rows[offset : offset + FORM_ROWS] for offset in range(0, len(rows), FORM_ROWS)]
    result: list[TemplatePage] = []
    for index, chunk in enumerate(chunks):
        names = tuple(dict.fromkeys(title for title, _ in chunk))
        short = ", ".join(name.split(": ", 1)[-1].replace(" буквы", "") for name in names)
        result.append(
            TemplatePage(
                first_page + index,
                f"Пропись {index + 1}/{len(chunks)}: {short}",
                _form_cells([row for _, row in chunk]),
                cursive=True,
                groups=names,
            )
        )
    return result


def _short_group_name(title: str) -> str:
    """«Заглавные русские буквы» → «заглавные русские»: page titles stay one line."""
    words = [word for word in title.split() if word.lower() not in ("буквы", "символы")]
    return " ".join(words).lower() if words else title.lower()


def _flow_print_pages(groups: tuple[tuple[str, tuple[str, ...]], ...]) -> list[TemplatePage]:
    """HW-SFF-5.0: all print characters in one flow, 30 cells per page."""
    flow = [(title, character) for title, group in groups for character in group]
    chunks = [flow[offset : offset + CELLS_PER_PRINT_PAGE] for offset in range(0, len(flow), CELLS_PER_PRINT_PAGE)]
    result: list[TemplatePage] = []
    for index, chunk in enumerate(chunks):
        names = tuple(dict.fromkeys(title for title, _ in chunk))
        title = f"Символы {index + 1}/{len(chunks)}: " + ", ".join(_short_group_name(name) for name in names)
        characters = tuple(character for _, character in chunk)
        result.append(TemplatePage(index + 2, title, _cells_for(characters), groups=names))
    return result


def _grouped_print_pages(groups: tuple[tuple[str, tuple[str, ...]], ...]) -> list[TemplatePage]:
    """HW-SFF-3.1 / 4.0: each character group starts a new page."""
    result: list[TemplatePage] = []
    page_number = 2
    for title, characters in groups:
        for offset in range(0, len(characters), CELLS_PER_PRINT_PAGE):
            chunk = characters[offset : offset + CELLS_PER_PRINT_PAGE]
            suffix = "" if len(characters) <= CELLS_PER_PRINT_PAGE else f" · {offset // CELLS_PER_PRINT_PAGE + 1}"
            result.append(TemplatePage(page_number, title + suffix, _cells_for(chunk), groups=(title,)))
            page_number += 1
    return result


def pages(version: str = TEMPLATE_VERSION) -> tuple[TemplatePage, ...]:
    """Cell pages of a template version in PDF order, numbered as in the PDF.

    Page 1 is the instruction page (in HW-SFF-5.0 it also holds the control
    sentences); older versions end with a separate control page. Neither is
    part of this list.
    """
    groups = character_groups(version)
    result = _flow_print_pages(groups) if version in FLOW_VERSIONS else _grouped_print_pages(groups)
    if not has_cursive(version):
        return tuple(result)
    page_number = result[-1].page_number + 1
    if version == TEMPLATE_VERSION:
        return tuple(result + _form_pages(page_number))
    per_page = CURSIVE_COLUMNS * CURSIVE_ROWS
    for title, characters in CURSIVE_GROUPS:
        for offset in range(0, len(characters), per_page):
            chunk = characters[offset : offset + per_page]
            suffix = "" if len(characters) <= per_page else f" · {offset // per_page + 1}"
            result.append(
                TemplatePage(page_number, title + suffix, _cursive_cells_for(chunk), cursive=True, groups=(title,))
            )
            page_number += 1
    return tuple(result)


def template_page_count(version: str = TEMPLATE_VERSION) -> int:
    """HW-SFF-5.0/6.0: instructions with the control boxes + cell pages.
    Older versions: instruction page + cell pages + control page."""
    return len(pages(version)) + (1 if version in FLOW_VERSIONS else 2)


def control_page_number(version: str = TEMPLATE_VERSION) -> int:
    return 1 if version in FLOW_VERSIONS else template_page_count(version)


def cursive_cell_count(version: str = TEMPLATE_VERSION) -> int:
    return sum(len(page.cells) for page in pages(version) if page.cursive)


def version_for_page_count(page_count: int) -> str | None:
    """Fallback when no page QR can be read. HW-SFF-6.0 and 5.0 both have
    11 pages: the current version wins (a page QR normally tells them apart)."""
    for version in TEMPLATE_VERSIONS:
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
    marker_top = PAGE_HEIGHT_MM - MARKER_MARGIN_MM - MARKER_SIZE_MM
    for top in CONTROL_TOPS_MM:
        if top + CONTROL_BOX_TOP_OFFSET_MM + CONTROL_BOX_HEIGHT_MM > marker_top:
            raise RuntimeError("Control box overlaps the page markers")
    for version in TEMPLATE_VERSIONS:
        for page in pages(version):
            for cell in page.cells:
                if cell.x_mm < 0 or cell.y_mm < 0:
                    raise RuntimeError("Template cell is outside page")
                if cell.x_mm + cell.width_mm > PAGE_WIDTH_MM:
                    raise RuntimeError("Template cell exceeds page width")
                if cell.y_mm + cell.height_mm > PAGE_HEIGHT_MM - 12:
                    raise RuntimeError("Template cell exceeds page height")


assert_spec()
