"""CLI worker for deterministic handwriting template processing.

Commands emit one JSON object to stdout. Diagnostic output goes to stderr so
the NestJS adapter can parse results without guessing.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from dataclasses import asdict
from pathlib import Path
from typing import Any, Iterable

from template_spec import (
    CONTROL_BOX_HEIGHT_MM,
    CONTROL_BOX_TOP_OFFSET_MM,
    CONTROL_SENTENCES,
    CURSIVE_MARK_INSET_MM,
    FORM_MARK_INSET_MM,
    FORM_ALONE,
    FORM_FINAL,
    FORM_INITIAL,
    FORM_LEGACY,
    FORM_MEDIAL,
    FORM_FREE,
    FORM_TEMPLATE_VERSION,
    FORM_TITLES,
    MARKER_MARGIN_MM,
    MARKER_SIZE_MM,
    PAGE_HEIGHT_MM,
    PAGE_WIDTH_MM,
    SEVEN_PRINT_VERSIONS,
    SEVEN_VERSIONS,
    SEVEN_X_HEIGHT_MM,
    STYLE_VERSIONS,
    TEMPLATE_VERSION,
    TEMPLATE_VERSIONS,
    WORD_BOX_HEIGHT_MM,
    WORD_BOX_LEFT_MM,
    WORD_BOX_TOP_OFFSET_MM,
    WORD_BOX_WIDTH_MM,
    WORD_GRID_MM,
    WORD_LINES,
    all_characters,
    all_cursive_characters,
    control_page_number,
    cursive_cell_count,
    cursive_required,
    is_cursive_cell,
    has_entry,
    has_exit,
    control_tops_mm,
    pages,
    template_page_count,
    version_for_page_count,
    word_row_tops_mm,
    words_page_number,
)

# Height of the x-height guide above the baseline in a cursive cell.
CURSIVE_X_HEIGHT_MM = 7.0

UNITS_PER_EM = 1000
RENDER_DPI = 300
MAX_INPUT_BYTES = 20_000_000
MAX_PAGES = 20


class ProcessingError(Exception):
    def __init__(self, code: str, message: str, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.code = code
        self.details = details or {}


def _dependencies() -> tuple[Any, Any, Any, Any, Any, Any]:
    try:
        import cv2
        import numpy as np
        import pypdfium2 as pdfium
        from PIL import Image, ImageDraw
        from reportlab.lib.colors import Color, black
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        from reportlab.pdfgen import canvas
        from skimage.morphology import skeletonize
    except ImportError as error:
        raise ProcessingError("DEPENDENCY_MISSING", str(error)) from error
    return cv2, pdfium, np, (Image, ImageDraw), (Color, black, pdfmetrics, TTFont, canvas), skeletonize


def _font_path() -> Path:
    configured = os.getenv("HANDWRITING_TEMPLATE_FONT_PATH")
    candidates = [
        Path(configured) if configured else None,
        # Bundled with the engine (SIL OFL), so the template never depends on
        # the fonts of the host image.
        Path(__file__).resolve().parent / "fonts" / "Inter-Regular.ttf",
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("C:/Windows/Fonts/arial.ttf"),
    ]
    for candidate in candidates:
        if candidate is not None and candidate.is_file():
            return candidate
    raise ProcessingError(
        "TEMPLATE_FONT_MISSING",
        "A Cyrillic font is required. Configure HANDWRITING_TEMPLATE_FONT_PATH.",
    )


FONTS_DIRECTORY = Path(__file__).resolve().parent / "fonts"
# School-like «пропись» for the grey sample in a cursive cell label (SIL OFL).
# Marck Script has no Kyrgyz letters, Bad Script draws those.
CURSIVE_SAMPLE_FONT = FONTS_DIRECTORY / "MarckScript-Regular.ttf"
CURSIVE_SAMPLE_FALLBACK_FONT = FONTS_DIRECTORY / "BadScript-Regular.ttf"
CURSIVE_SAMPLE_FALLBACK_CHARACTERS = frozenset("ҢңӨөҮү")
# The sample lies inside the label strip (LABEL_BOTTOM_MM × LABEL_RIGHT_MM),
# which glyph extraction never reads: loops below its baseline end ~5.4 mm
# under the cell top, the standard crop starts at 7 mm.
CURSIVE_SAMPLE_SIZE_PT = 12.0
CURSIVE_SAMPLE_BASELINE_MM = 4.0
CURSIVE_SAMPLE_X_MM = 6.0


def _register_cursive_sample_fonts(pdfmetrics: Any, TTFont: Any) -> tuple[str, str] | None:
    """(main, fallback) font names, or None: the blank is still usable without samples."""
    if not (CURSIVE_SAMPLE_FONT.is_file() and CURSIVE_SAMPLE_FALLBACK_FONT.is_file()):
        return None
    names = ("HandWriteCursiveSample", "HandWriteCursiveSampleFallback")
    pdfmetrics.registerFont(TTFont(names[0], str(CURSIVE_SAMPLE_FONT)))
    pdfmetrics.registerFont(TTFont(names[1], str(CURSIVE_SAMPLE_FALLBACK_FONT)))
    return names


# Math signs the bundled Inter has no glyphs for: their cell labels are drawn
# as lines (in a box of `size`, from the label baseline up).
def _draw_label_symbol(document: Any, character: str, x: float, y: float, size: float) -> bool:
    s = size
    lines: list[tuple[float, float, float, float]] = []
    arcs: list[tuple[float, float]] = []  # (start angle, extent) of the s×s circle
    if character == "≡":
        lines = [(0, h * s, s, h * s) for h in (0.15, 0.5, 0.85)]
    elif character == "∇":
        lines = [(0, s, s, s), (s, s, s / 2, 0), (s / 2, 0, 0, s)]
    elif character in ("∈", "∉", "⊂"):
        lines = [(s / 2, s, s, s), (s / 2, 0, s, 0)]
        arcs = [(90, 180)]
        if character != "⊂":
            lines.append((0, s / 2, s, s / 2))
        if character == "∉":
            lines.append((0.15 * s, -0.2 * s, 0.85 * s, 1.2 * s))
    elif character == "∪":
        lines = [(0, s, 0, s / 2), (s, s, s, s / 2)]
        arcs = [(180, 180)]
    elif character == "∩":
        lines = [(0, 0, 0, s / 2), (s, 0, s, s / 2)]
        arcs = [(0, 180)]
    elif character == "∀":
        lines = [(0, s, s / 2, 0), (s / 2, 0, s, s), (0.25 * s, s / 2, 0.75 * s, s / 2)]
    elif character == "∃":
        lines = [(0, s, s, s), (s, s, s, 0), (s, 0, 0, 0), (0.2 * s, s / 2, s, s / 2)]
    elif character == "∠":
        lines = [(s, s, 0, 0), (0, 0, s, 0)]
    elif character == "⊥":
        lines = [(s / 2, s, s / 2, 0), (0, 0, s, 0)]
    elif character == "∥":
        lines = [(0.3 * s, 0, 0.3 * s, s), (0.7 * s, 0, 0.7 * s, s)]
    else:
        return False
    for x1, y1, x2, y2 in lines:
        document.line(x + x1, y + y1, x + x2, y + y2)
    for start, extent in arcs:
        # the semicircles end where the straight parts begin (x = s/2)
        document.arc(x, y, x + s, y + s, start, extent)
    return True


def generate_template(reference: str, output: Path, version: str = TEMPLATE_VERSION) -> dict[str, Any]:
    """Clients get an HW-SFF-7.1 blank of their style; older grids are kept for tests."""
    _, _, _, _, reportlab, _ = _dependencies()
    Color, black, pdfmetrics, TTFont, canvas = reportlab
    from reportlab.graphics import renderPDF
    from reportlab.graphics.barcode.qr import QrCodeWidget
    from reportlab.graphics.shapes import Drawing
    font_path = _font_path()
    font_name = "HandWriteTemplateFont"
    pdfmetrics.registerFont(TTFont(font_name, str(font_path)))
    sample_fonts = _register_cursive_sample_fonts(pdfmetrics, TTFont) if version in SEVEN_VERSIONS else None
    mm = 72.0 / 25.4
    output.parent.mkdir(parents=True, exist_ok=True)
    document = canvas.Canvas(str(output), pagesize=(PAGE_WIDTH_MM * mm, PAGE_HEIGHT_MM * mm), pageCompression=1)
    document.setTitle(f"HandWrite {version} {reference}")
    document.setAuthor("HANDWRITE_KGZ")
    template_pages = pages(version)
    total_pages = template_page_count(version)
    control_on_first_page = control_page_number(version) == 1

    def marker(x_mm: float, y_mm: float) -> None:
        document.setFillColor(black)
        document.rect(x_mm * mm, (PAGE_HEIGHT_MM - y_mm - MARKER_SIZE_MM) * mm, MARKER_SIZE_MM * mm, MARKER_SIZE_MM * mm, fill=1, stroke=0)

    def header(page_number: int, title: str) -> None:
        document.setFillColor(black)
        document.setFont(font_name, 12)
        # a long title would run into the QR code and the corner marker,
        # which then cannot be found on the scan
        limit = (PAGE_WIDTH_MM - 36 - 18) * mm
        if pdfmetrics.stringWidth(title, font_name, 12) > limit:
            while title and pdfmetrics.stringWidth(title + "…", font_name, 12) > limit:
                title = title[:-1]
            title = title.rstrip(" ,") + "…"
        document.drawString(18 * mm, (PAGE_HEIGHT_MM - 15) * mm, title)
        document.setFont(font_name, 7)
        document.drawString(18 * mm, (PAGE_HEIGHT_MM - 21) * mm, f"{version} · {reference} · страница {page_number}/{total_pages}")
        for x, y in (
            (MARKER_MARGIN_MM, MARKER_MARGIN_MM),
            (PAGE_WIDTH_MM - MARKER_MARGIN_MM - MARKER_SIZE_MM, MARKER_MARGIN_MM),
            (MARKER_MARGIN_MM, PAGE_HEIGHT_MM - MARKER_MARGIN_MM - MARKER_SIZE_MM),
            (PAGE_WIDTH_MM - MARKER_MARGIN_MM - MARKER_SIZE_MM, PAGE_HEIGHT_MM - MARKER_MARGIN_MM - MARKER_SIZE_MM),
        ):
            marker(x, y)
        payload = f"HWSFF|{version}|{reference}|{page_number}|{total_pages}"
        qr = QrCodeWidget(payload)
        x1, y1, x2, y2 = qr.getBounds()
        size = 16 * mm
        drawing = Drawing(size, size, transform=[size / (x2 - x1), 0, 0, size / (y2 - y1), 0, 0])
        drawing.add(qr)
        renderPDF.draw(drawing, document, (PAGE_WIDTH_MM - 34) * mm, (PAGE_HEIGHT_MM - 35) * mm)

    light = Color(0.72, 0.72, 0.72)
    # darker than the guides so the letter shape reads, still far too light
    # for the ink threshold of glyph extraction
    sample_grey = Color(0.55, 0.55, 0.55)

    def control_boxes(tops: tuple[float, ...]) -> None:
        for sentence, top in zip(CONTROL_SENTENCES, tops):
            box_top = top + CONTROL_BOX_TOP_OFFSET_MM
            document.setFillColor(black)
            document.setFont(font_name, 10)
            document.drawString(18 * mm, (PAGE_HEIGHT_MM - top) * mm, sentence)
            document.setStrokeColor(light)
            document.rect(
                18 * mm,
                (PAGE_HEIGHT_MM - box_top - CONTROL_BOX_HEIGHT_MM) * mm,
                174 * mm,
                CONTROL_BOX_HEIGHT_MM * mm,
                fill=0,
                stroke=1,
            )
            for offset in (30, 42):
                document.line(22 * mm, (PAGE_HEIGHT_MM - top - offset) * mm, 188 * mm, (PAGE_HEIGHT_MM - top - offset) * mm)

    header(1, "Шаблон индивидуального почерка")
    document.setFont(font_name, 10)
    instructions = (
        "1. Печатайте в масштабе 100%, без подгонки страницы.",
        "2. Пишите по одному указанному символу внутри каждой ячейки.",
        "3. Используйте обычную синюю или чёрную ручку, не карандаш.",
        "4. Не выходите за рамки и не закрашивайте ячейки.",
        "5. Сканируйте или фотографируйте при ровном освещении.",
        "6. Не обрезайте края и четыре чёрных контрольных маркера.",
        "7. Соберите все страницы по порядку в один PDF.",
        "8. «Пропись» — по желанию: в каждой клетке ОДНА буква, как в тетради.",
        "   Строчные — три раза: в начале слова, в середине и в конце.",
        "   Точка слева — соединение входит в букву, точка справа — выходит из неё.",
        "   Если их не заполнить, почерк будет писать только печатными буквами.",
    )
    if version in SEVEN_PRINT_VERSIONS:
        instructions = instructions[:7]
    elif version in SEVEN_VERSIONS:
        instructions = instructions[:7] + (
            "8. «Пропись»: пишите букву как в тетради, по светлому образцу в углу клетки —",
            "   с подводом слева и хвостиком вправо. Образец не обводите. Строчные — два раза.",
            "   Пунктир — высота строчной буквы. Остальные символы — печатными.",
        )
    elif version != FORM_TEMPLATE_VERSION:
        instructions = instructions[:7] + (
            "8. «Пропись» — по желанию: в каждой клетке ОДНА буква, как в тетради:",
            "   начните у точки на линии, в конце — короткий хвостик вправо.",
            "   Если их не заполнить, почерк будет писать только печатными буквами.",
        )
    if control_on_first_page:
        number = int(instructions[-1].strip().split(".")[0]) + 1 if instructions[-1][0].isdigit() else 9
        instructions += (f"{number}. Ниже на этой странице перепишите два контрольных предложения.",)
    if words_page_number(version) is not None:
        number = int(instructions[-1].strip().split(".")[0]) + 1
        # one line: the «пропись» instructions already reach the control sentences
        instructions += (f"{number}. На последней странице — слова: пишите по клеткам, как в тетради.",)
    if control_on_first_page:
        last_line_mm = 45 + 5.5 * (len(instructions) - 1)
        if last_line_mm > control_tops_mm(version)[0] - 6:
            raise RuntimeError("Instructions run into the control sentences")
    y = PAGE_HEIGHT_MM - 45
    for line in instructions:
        document.drawString(18 * mm, y * mm, line)
        y -= 5.5
    if control_on_first_page:
        control_boxes(control_tops_mm(version))
    document.showPage()

    for page_index, specification in enumerate(template_pages, start=2):
        header(page_index, specification.title)
        document.setFont(font_name, 7)
        if version in SEVEN_VERSIONS:
            document.drawString(
                14 * mm,
                (PAGE_HEIGHT_MM - 28) * mm,
                "Пропись — по образцу в углу клетки, с подводом и хвостиком; образец не обводите; пунктир — высота строчной."
                if specification.cursive
                else "Напишите указанный символ один раз. Светлые линии и подпись не обводите.",
            )
        elif specification.cursive and version == FORM_TEMPLATE_VERSION:
            document.drawString(14 * mm, (PAGE_HEIGHT_MM - 28) * mm, "Пропись (по желанию): одна буква в клетке, не цепочка.")
            document.drawString(
                14 * mm,
                (PAGE_HEIGHT_MM - 32) * mm,
                "Точка слева — начните соединением от неё, точка справа — закончите соединением к ней.",
            )
        elif specification.cursive:
            document.drawString(
                14 * mm,
                (PAGE_HEIGHT_MM - 28) * mm,
                "Пропись (по желанию): одна буква в клетке, не цепочка. Начните у точки на линии, в конце — короткий хвостик вправо.",
            )
        else:
            document.drawString(14 * mm, (PAGE_HEIGHT_MM - 28) * mm, "Напишите указанный символ один раз. Светлые линии и подпись не обводите.")
        for cell in specification.cells:
            x = cell.x_mm * mm
            bottom = (PAGE_HEIGHT_MM - cell.y_mm - cell.height_mm) * mm
            width = cell.width_mm * mm
            height = cell.height_mm * mm
            document.setStrokeColor(light)
            document.setLineWidth(0.35)
            document.rect(x, bottom, width, height, fill=0, stroke=1)
            baseline = (PAGE_HEIGHT_MM - cell.y_mm - cell.baseline_mm) * mm
            document.line(x + 2 * mm, baseline, x + width - 2 * mm, baseline)
            document.setFillColor(light)
            document.setFont(font_name, 8)
            cursive_cell = is_cursive_cell(specification, cell)
            if cell.form == FORM_FREE:
                label = cell.character
            elif cell.form == FORM_INITIAL and cell.character.isupper():
                label = cell.character
            elif cell.form in FORM_TITLES:
                label = f"{cell.character} · {FORM_TITLES[cell.form]}"
            elif cell.form == FORM_ALONE:
                label = f"{cell.character} · отдельно"
            else:
                label = f"{cell.character} · U+{ord(cell.character):04X}"
            label_x, label_y = x + 2 * mm, bottom + height - 5 * mm
            if _draw_label_symbol(document, cell.character, label_x, label_y, 2.1 * mm):
                # the font has no such glyph: the sign is drawn, the code follows
                label_x += 2.6 * mm
                label = label[len(cell.character) :]
            document.drawString(label_x, label_y, label)
            if cursive_cell and cell.form == FORM_FREE and sample_fonts is not None:
                # the printed label names the letter, the grey «пропись» shows
                # how it is written: a printed «т» or «д» invites a printed one
                document.setFillColor(sample_grey)
                document.setFont(
                    sample_fonts[1] if cell.character in CURSIVE_SAMPLE_FALLBACK_CHARACTERS else sample_fonts[0],
                    CURSIVE_SAMPLE_SIZE_PT,
                )
                document.drawString(
                    x + CURSIVE_SAMPLE_X_MM * mm,
                    bottom + height - CURSIVE_SAMPLE_BASELINE_MM * mm,
                    cell.character,
                )
            if cursive_cell:
                # x-height guide and the entry/exit marks on the baseline
                document.setDash(1.5, 1.5)
                guide = SEVEN_X_HEIGHT_MM if cell.form == FORM_FREE else CURSIVE_X_HEIGHT_MM
                x_height = baseline + guide * mm
                document.line(x + 2 * mm, x_height, x + width - 2 * mm, x_height)
                document.setDash()
                if cell.form == FORM_FREE:
                    continue  # HW-SFF-7.0-C: no marks, the joins are found
                # where the entry stroke starts and (HW-SFF-6.0) where the exit ends
                inset = _mark_inset_mm(cell) * mm
                if has_entry(cell.form):
                    document.circle(x + inset, baseline, 0.6 * mm, fill=1, stroke=0)
                if cell.form != FORM_LEGACY and has_exit(cell.form):
                    document.circle(x + width - inset, baseline, 0.6 * mm, fill=1, stroke=0)
        document.showPage()

    words_page = words_page_number(version)
    if words_page is not None:
        header(words_page, "Слова вашим почерком")
        document.setFont(font_name, 8)
        document.drawString(
            14 * mm,
            (PAGE_HEIGHT_MM - 28) * mm,
            "Перепишите каждую строку слов в клетки под ней, как в тетради: обычным размером, одной строкой.",
        )
        for words, top in zip(WORD_LINES, word_row_tops_mm()):
            document.setFillColor(black)
            document.setFont(font_name, 10)
            document.drawString(WORD_BOX_LEFT_MM * mm, (PAGE_HEIGHT_MM - top - 4) * mm, words)
            box_top = top + WORD_BOX_TOP_OFFSET_MM
            left = WORD_BOX_LEFT_MM * mm
            right = (WORD_BOX_LEFT_MM + WORD_BOX_WIDTH_MM) * mm
            document.setStrokeColor(light)
            document.setLineWidth(0.25)
            # the 5 mm grid of a school notebook
            row = 0.0
            while row <= WORD_BOX_HEIGHT_MM + 1e-6:
                y = (PAGE_HEIGHT_MM - box_top - row) * mm
                document.line(left, y, right, y)
                row += WORD_GRID_MM
            column = 0.0
            while column <= WORD_BOX_WIDTH_MM + 1e-6:
                x = (WORD_BOX_LEFT_MM + column) * mm
                document.line(x, (PAGE_HEIGHT_MM - box_top) * mm, x, (PAGE_HEIGHT_MM - box_top - WORD_BOX_HEIGHT_MM) * mm)
                column += WORD_GRID_MM
            document.setLineWidth(0.35)
        document.showPage()

    if not control_on_first_page:
        header(total_pages, "Контрольные предложения")
        document.setFont(font_name, 8)
        document.drawString(14 * mm, (PAGE_HEIGHT_MM - 28) * mm, "Перепишите каждое предложение своей обычной ручкой в поле под образцом.")
        control_boxes(control_tops_mm(version))
        document.showPage()
    document.save()
    return {"status": "OK", "templateVersion": version, "reference": reference, "pageCount": total_pages}


def _order_points(points: list[tuple[int, int]]) -> list[tuple[int, int]]:
    if len(points) < 3:
        return points
    ordered = [points.pop(0)]
    while points:
        x, y = ordered[-1]
        index = min(range(len(points)), key=lambda i: (points[i][0] - x) ** 2 + (points[i][1] - y) ** 2)
        ordered.append(points.pop(index))
    return ordered


def _trace_skeleton(
    mask: Any,
    cv2: Any,
    np: Any,
    skeletonize: Any,
    frame: tuple[int, int, int] | None = None,
    allow_dots: bool = False,
) -> list[dict[str, Any]]:
    """Vectorizes the ink mask into strokes in font units (0..1000).

    ``frame`` = (y_offset_px, frame_height_px, frame_width_px) maps the mask
    into the standard cell frame, so a glyph traced from a taller crop keeps
    the same scale and baseline as every other glyph (parts above the
    standard frame get negative Y). ``allow_dots`` turns ink blobs whose
    skeleton is too short to trace (a full stop, a colon) into a tiny stroke.
    """
    skeleton = skeletonize(mask > 0)
    coordinates = [tuple(map(int, point)) for point in np.argwhere(skeleton)]
    if len(coordinates) < 8 and not allow_dots:
        return []
    pixel_set = set(coordinates)

    def neighbours(point: tuple[int, int]) -> list[tuple[int, int]]:
        y, x = point
        return [
            (y + dy, x + dx)
            for dy in (-1, 0, 1)
            for dx in (-1, 0, 1)
            if (dy or dx) and (y + dy, x + dx) in pixel_set
        ]

    nodes = {point for point in pixel_set if len(neighbours(point)) != 2}
    if not nodes:
        nodes.add(min(pixel_set))
    visited: set[frozenset[tuple[int, int]]] = set()
    paths: list[list[tuple[int, int]]] = []

    def walk(start: tuple[int, int], following: tuple[int, int]) -> list[tuple[int, int]]:
        path = [start, following]
        previous, current = start, following
        visited.add(frozenset((previous, current)))
        while current not in nodes or current == start:
            available = [candidate for candidate in neighbours(current) if candidate != previous and frozenset((current, candidate)) not in visited]
            if not available:
                break
            next_point = available[0]
            path.append(next_point)
            visited.add(frozenset((current, next_point)))
            previous, current = current, next_point
            if current == start:
                break
        return path

    for node in sorted(nodes):
        for neighbour in neighbours(node):
            edge = frozenset((node, neighbour))
            if edge not in visited:
                path = walk(node, neighbour)
                if len(path) >= 4:
                    paths.append(path)
    for point in sorted(pixel_set):
        for neighbour in neighbours(point):
            edge = frozenset((point, neighbour))
            if edge not in visited:
                path = walk(point, neighbour)
                if len(path) >= 4:
                    paths.append(path)

    strokes: list[dict[str, Any]] = []
    y_offset, height, width = frame if frame is not None else (0, mask.shape[0], mask.shape[1])

    def to_units(x: float, y: float) -> dict[str, float]:
        return {
            "x": round(float(x) / max(width - 1, 1) * UNITS_PER_EM, 3),
            "y": round(float(y - y_offset) / max(height - 1, 1) * UNITS_PER_EM, 3),
        }

    for path in paths:
        contour = np.array([[[x, y]] for y, x in path], dtype=np.int32)
        simplified = cv2.approxPolyDP(contour, 1.2, False).reshape(-1, 2)
        if len(simplified) < 2:
            continue
        points = [to_units(x, y) for x, y in simplified]
        strokes.append({"points": points, "closed": path[0] == path[-1]})
    if allow_dots:
        traced = {point for path in paths if len(path) >= 4 for point in path}
        count, labels, stats, centroids = cv2.connectedComponentsWithStats(mask, 8)
        for label in range(1, count):
            if any(labels[y, x] == label for y, x in traced):
                continue
            centre_x, centre_y = centroids[label]
            half = max(1.0, stats[label, cv2.CC_STAT_WIDTH] / 4)
            strokes.append(
                {
                    "points": [to_units(centre_x - half, centre_y), to_units(centre_x + half, centre_y)],
                    "closed": False,
                }
            )
    return strokes


def _find_markers(gray: Any, cv2: Any, np: Any) -> list[tuple[float, float]]:
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    _, binary = cv2.threshold(blurred, 70, 255, cv2.THRESH_BINARY_INV)
    contours, _ = cv2.findContours(binary, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    height, width = gray.shape
    candidates: list[tuple[float, float, float]] = []
    for contour in contours:
        area = cv2.contourArea(contour)
        x, y, w, h = cv2.boundingRect(contour)
        if area < width * height * 0.00015 or area > width * height * 0.004:
            continue
        if min(w, h) <= 0 or max(w, h) / min(w, h) > 1.35:
            continue
        fill = area / (w * h)
        if fill < 0.65:
            continue
        candidates.append((x + w / 2, y + h / 2, area))
    corners = ((0.0, 0.0), (float(width), 0.0), (0.0, float(height)), (float(width), float(height)))
    selected: list[tuple[float, float]] = []
    for corner_x, corner_y in corners:
        nearby = [candidate for candidate in candidates if abs(candidate[0] - corner_x) < width * 0.25 and abs(candidate[1] - corner_y) < height * 0.25]
        if not nearby:
            raise ProcessingError("MARKERS_NOT_FOUND", "Four page markers are required")
        best = min(nearby, key=lambda item: (item[0] - corner_x) ** 2 + (item[1] - corner_y) ** 2)
        selected.append((best[0], best[1]))
    return selected


def _align_transform(gray: Any, cv2: Any, np: Any) -> tuple[Any, tuple[int, int]]:
    """Perspective transform from the rendered page to the aligned page, and the aligned size."""
    markers = _find_markers(gray, cv2, np)
    target_width = int(PAGE_WIDTH_MM / 25.4 * RENDER_DPI)
    target_height = int(PAGE_HEIGHT_MM / 25.4 * RENDER_DPI)
    margin_x = int((MARKER_MARGIN_MM + MARKER_SIZE_MM / 2) / PAGE_WIDTH_MM * target_width)
    margin_y = int((MARKER_MARGIN_MM + MARKER_SIZE_MM / 2) / PAGE_HEIGHT_MM * target_height)
    source = np.float32(markers)
    target = np.float32(((margin_x, margin_y), (target_width - margin_x, margin_y), (margin_x, target_height - margin_y), (target_width - margin_x, target_height - margin_y)))
    return cv2.getPerspectiveTransform(source, target), (target_width, target_height)


def _align_page(gray: Any, cv2: Any, np: Any) -> Any:
    transform, size = _align_transform(gray, cv2, np)
    return cv2.warpPerspective(gray, transform, size, borderValue=255)


# A blank filled in on a tablet or phone keeps every pen stroke as a PDF ink
# annotation: the exact path of the pen, in the order and direction it was
# written. That is the hand itself; tracing the rendered picture only
# guesses it (the tracer breaks a letter at every crossing and rounds it to
# pixels). Points of a stroke closer than this (aligned pixels) are one.
INK_MIN_STEP_PX = 0.6
# A stroke shorter than this (aligned pixels) is a dot.
INK_DOT_PX = 4.0
PDF_ANNOT_INK = 15


class PageInk:
    """Pen strokes of one page in aligned-page pixels, in writing order."""

    def __init__(self, strokes: list[Any]) -> None:
        self.strokes = strokes

    def in_rect(self, x1: float, y1: float, x2: float, y2: float) -> list[Any]:
        """Strokes with most of their points inside the rectangle."""
        chosen = []
        for stroke in self.strokes:
            inside = ((stroke[:, 0] >= x1) & (stroke[:, 0] <= x2) & (stroke[:, 1] >= y1) & (stroke[:, 1] <= y2)).sum()
            if inside * 2 > len(stroke):
                chosen.append(stroke)
        return chosen


def _page_ink(document: Any, page_number: int, transform: Any, cv2: Any, np: Any) -> PageInk | None:
    """Ink annotations of a page mapped into the aligned page; None without any."""
    try:
        import pypdfium2.raw as pdfium_raw  # type: ignore[import-not-found]
    except ImportError:  # pragma: no cover - pypdfium2 is a dependency
        return None
    page = document[page_number - 1]
    _, page_height = page.get_size()
    scale = RENDER_DPI / 72.0
    strokes: list[Any] = []
    for index in range(pdfium_raw.FPDFPage_GetAnnotCount(page)):
        annotation = pdfium_raw.FPDFPage_GetAnnot(page, index)
        if not annotation:
            continue
        try:
            if pdfium_raw.FPDFAnnot_GetSubtype(annotation) != PDF_ANNOT_INK:
                continue
            for path in range(pdfium_raw.FPDFAnnot_GetInkListCount(annotation)):
                count = pdfium_raw.FPDFAnnot_GetInkListPath(annotation, path, None, 0)
                if count <= 0:
                    continue
                buffer = (pdfium_raw.FS_POINTF * count)()
                pdfium_raw.FPDFAnnot_GetInkListPath(annotation, path, buffer, count)
                rendered = np.float32([[[point.x * scale, (page_height - point.y) * scale]] for point in buffer])
                aligned = cv2.perspectiveTransform(rendered, transform).reshape(-1, 2)
                kept = [aligned[0]]
                for point in aligned[1:]:
                    if float(np.hypot(*(point - kept[-1]))) >= INK_MIN_STEP_PX:
                        kept.append(point)
                strokes.append(np.float64(kept))
        finally:
            pdfium_raw.FPDFPage_CloseAnnot(annotation)
    return PageInk(strokes) if strokes else None


def _ink_cell_strokes(
    ink: PageInk | None, aligned: Any, cell: Any
) -> list[Any]:
    """Pen strokes written in a cell, in aligned-page pixels."""
    if ink is None:
        return []
    pixels_per_mm_x = aligned.shape[1] / PAGE_WIDTH_MM
    pixels_per_mm_y = aligned.shape[0] / PAGE_HEIGHT_MM
    return ink.in_rect(
        cell.x_mm * pixels_per_mm_x,
        (cell.y_mm + LABEL_BOTTOM_MM * 0.5) * pixels_per_mm_y,
        (cell.x_mm + cell.width_mm) * pixels_per_mm_x,
        (cell.y_mm + cell.height_mm) * pixels_per_mm_y,
    )


def _ink_to_crop(strokes: list[Any], aligned: Any, cell: Any, y_offset: int) -> list[Any]:
    """Pen strokes in the pixels of the cell crop (the frame `_trace_skeleton` maps)."""
    pixels_per_mm_x = aligned.shape[1] / PAGE_WIDTH_MM
    pixels_per_mm_y = aligned.shape[0] / PAGE_HEIGHT_MM
    left = int((cell.x_mm + 2.2) * pixels_per_mm_x)
    top = int((cell.y_mm + STANDARD_TOP_INSET_MM) * pixels_per_mm_y) - y_offset
    return [stroke - (left, top) for stroke in strokes]


def _ink_units(crop_strokes: list[Any], frame: tuple[int, int, int], cv2: Any, np: Any) -> list[dict[str, Any]]:
    """Pen strokes (crop pixels) in font units, written as the hand wrote them."""
    y_offset, height, width = frame
    result: list[dict[str, Any]] = []
    for stroke in crop_strokes:
        length = float(np.hypot(*np.diff(stroke, axis=0).T).sum()) if len(stroke) > 1 else 0.0
        if length < INK_DOT_PX:
            # a tap of the pen: a short dash where it landed
            centre_x, centre_y = stroke.mean(axis=0)
            half = max(1.0, INK_DOT_PX / 4)
            points = [(centre_x - half, centre_y), (centre_x + half, centre_y)]
        else:
            simplified = cv2.approxPolyDP(np.float32(stroke).reshape(-1, 1, 2), 0.35, False).reshape(-1, 2)
            points = [tuple(point) for point in simplified]
            if len(points) < 2:
                points = [tuple(stroke[0]), tuple(stroke[-1])]
        result.append(
            {
                "points": [
                    {
                        "x": round(float(x) / max(width - 1, 1) * UNITS_PER_EM, 3),
                        "y": round(float(y - y_offset) / max(height - 1, 1) * UNITS_PER_EM, 3),
                    }
                    for x, y in points
                ],
                "closed": False,
            }
        )
    return result


def _decode_template_qr(gray: Any, detector: Any, cv2: Any) -> str:
    """Reads the page QR. The default OpenCV detector misses some payloads
    even on a clean render (page 3 of HW-SFF-4.0), so an upscaled top-right
    crop and the ArUco-based detector are tried as well."""
    height, width = gray.shape
    top_right = gray[: int(height * 0.28), int(width * 0.68) :]
    upscaled = cv2.resize(top_right, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC)
    detectors = [detector]
    if hasattr(cv2, "QRCodeDetectorAruco"):
        detectors.append(cv2.QRCodeDetectorAruco())
    for current in detectors:
        for candidate in (gray, top_right, upscaled):
            decoded, _, _ = current.detectAndDecode(candidate)
            if decoded:
                return decoded
            normalized = cv2.normalize(candidate, None, 0, 255, cv2.NORM_MINMAX)
            _, binary = cv2.threshold(
                normalized, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU
            )
            decoded, _, _ = current.detectAndDecode(binary)
            if decoded:
                return decoded
    return ""


# The standard crop starts below the light cell label. Tall capitals (Ж, К,
# Н, У) often reach into that strip, so a glyph touching the top of the
# standard crop is re-read from a crop that starts just under the cell frame.
STANDARD_TOP_INSET_MM = 7.0
STANDARD_BOTTOM_INSET_MM = 2.2
# «д», «у», «з» loop below the baseline almost to the cell frame.
CURSIVE_BOTTOM_INSET_MM = 1.0
EXTENDED_TOP_INSET_MM = 2.2
# Cell label «Ж · U+0416»: 8 pt text whose baseline is 5 mm under the cell top.
LABEL_BOTTOM_MM = 5.8
LABEL_RIGHT_MM = 24.0

# Characters that are small by nature: they get lenient size/ink thresholds
# and a dot fallback instead of being rejected as empty or too small.
SMALL_MARK_CHARACTERS = frozenset(
    {".", ",", ":", ";", "'", '"', "-", "—", "−", "×", "÷", "_", "=", "+", "*", "«", "»", "°", "~", "^", "`", "·", "′"}
)
# Tall thin strokes: a hand-drawn «|» or «l» is narrower than the width
# threshold of a letter (6% of the cell ≈ 1.8 mm), so only height is checked.
NARROW_CHARACTERS = frozenset({"|", "!", "1", "l", "I", "i", "j", "'", ":", ";"})


def _cell_crop(
    aligned: Any, cell: Any, top_inset: float = STANDARD_TOP_INSET_MM, bottom_inset: float = STANDARD_BOTTOM_INSET_MM
) -> Any | None:
    pixels_per_mm_x = aligned.shape[1] / PAGE_WIDTH_MM
    pixels_per_mm_y = aligned.shape[0] / PAGE_HEIGHT_MM
    inset_x = 2.2
    x1 = int((cell.x_mm + inset_x) * pixels_per_mm_x)
    x2 = int((cell.x_mm + cell.width_mm - inset_x) * pixels_per_mm_x)
    y1 = int((cell.y_mm + top_inset) * pixels_per_mm_y)
    y2 = int((cell.y_mm + cell.height_mm - bottom_inset) * pixels_per_mm_y)
    if x1 < 0 or y1 < 0 or x2 > aligned.shape[1] or y2 > aligned.shape[0]:
        return None
    crop = aligned[y1:y2, x1:x2]
    return crop if crop.size > 0 else None


def _cell_ink(crop: Any, cv2: Any) -> Any:
    normalized = cv2.divide(crop, cv2.GaussianBlur(crop, (0, 0), 21), scale=255)
    _, ink = cv2.threshold(normalized, 105, 255, cv2.THRESH_BINARY_INV)
    return ink


def _clean_ink(crop: Any, cv2: Any, np: Any, small: bool) -> tuple[Any, int]:
    ink = _cell_ink(crop, cv2)
    ink = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(ink, 8)
    minimum_area = max(6, int(crop.size * 0.00004)) if small else max(12, int(crop.size * 0.00035))
    clean = np.zeros_like(ink)
    kept = 0
    for label in range(1, count):
        if stats[label, cv2.CC_STAT_AREA] >= minimum_area:
            clean[labels == label] = 255
            kept += 1
    return clean, kept


def _drop_label_components(clean: Any, cv2: Any, pixels_per_mm_x: float, pixels_per_mm_y: float) -> tuple[Any, int]:
    """Removes blobs lying entirely inside the cell label strip of an extended crop."""
    band_bottom = (LABEL_BOTTOM_MM - EXTENDED_TOP_INSET_MM) * pixels_per_mm_y
    band_right = (LABEL_RIGHT_MM - 2.2) * pixels_per_mm_x
    count, labels, stats, _ = cv2.connectedComponentsWithStats(clean, 8)
    result = clean.copy()
    kept = 0
    for label in range(1, count):
        bottom = stats[label, cv2.CC_STAT_TOP] + stats[label, cv2.CC_STAT_HEIGHT]
        right = stats[label, cv2.CC_STAT_LEFT] + stats[label, cv2.CC_STAT_WIDTH]
        if bottom <= band_bottom and right <= band_right:
            result[labels == label] = 0
        else:
            kept += 1
    return result, kept


def _read_cell(
    aligned: Any, cell: Any, cv2: Any, np: Any, small: bool, bottom_inset: float = STANDARD_BOTTOM_INSET_MM
) -> tuple[Any, int, int, int, int] | None:
    """Clean ink of a cell: (mask, kept components, y offset, standard height, standard width).

    A glyph that runs into the label strip is read again from a taller crop;
    ``y offset`` is how many pixels that crop starts above the standard one.
    A smaller ``bottom_inset`` reads further down (cursive descender loops)
    while the standard height still defines the glyph frame.
    """
    standard = _cell_crop(aligned, cell)
    if standard is None:
        return None
    standard_height, standard_width = standard.shape
    crop = standard if bottom_inset == STANDARD_BOTTOM_INSET_MM else _cell_crop(aligned, cell, bottom_inset=bottom_inset)
    if crop is None:
        return None
    clean, kept_components = _clean_ink(crop, cv2, np, small)
    y_offset = 0
    ys, xs = np.nonzero(clean)
    if xs.size > 0 and ys.min() == 0:
        extended = _cell_crop(aligned, cell, EXTENDED_TOP_INSET_MM, bottom_inset)
        if extended is not None:
            clean, _ = _clean_ink(extended, cv2, np, small)
            clean, kept_components = _drop_label_components(
                clean,
                cv2,
                aligned.shape[1] / PAGE_WIDTH_MM,
                aligned.shape[0] / PAGE_HEIGHT_MM,
            )
            y_offset = extended.shape[0] - crop.shape[0]
    return clean, kept_components, y_offset, standard_height, standard_width


def _extract_glyph(
    aligned: Any, cell: Any, cv2: Any, np: Any, skeletonize: Any, ink: PageInk | None = None
) -> tuple[dict[str, Any] | None, str | None]:
    small = cell.character in SMALL_MARK_CHARACTERS
    read = _read_cell(aligned, cell, cv2, np, small)
    if read is None:
        return None, "CELL_OUTSIDE_PAGE"
    clean, kept_components, y_offset, standard_height, standard_width = read
    frame: tuple[int, int, int] | None = (y_offset, standard_height, standard_width) if y_offset > 0 else None
    if cell.baseline_mm != PRINT_BASELINE_MM or cell.height_mm != PRINT_CELL_HEIGHT_MM:
        # HW-SFF-7.0 cells are smaller: the glyph keeps the print-cell scale
        frame = _print_frame(aligned, cell, y_offset)
    ys, xs = np.nonzero(clean)
    if kept_components > 8:
        return None, "TOO_MANY_OBJECTS"
    ink_pixels = int(np.count_nonzero(clean))
    cell_area = standard_height * standard_width
    if xs.size == 0 or ink_pixels < cell_area * (0.00015 if small else 0.003):
        return None, "EMPTY_CELL"
    width_ratio = (xs.max() - xs.min() + 1) / standard_width
    height_ratio = (ys.max() - ys.min() + 1) / standard_height
    if small:
        if max(width_ratio, height_ratio) < 0.012:
            return None, "GLYPH_TOO_SMALL"
    elif height_ratio < 0.08 or (width_ratio < 0.06 and cell.character not in NARROW_CHARACTERS):
        return None, "GLYPH_TOO_SMALL"
    if width_ratio > 0.98 or height_ratio > 1.2 or xs.min() == 0 or ys.min() == 0:
        return None, "GLYPH_TOUCHES_BORDER"
    pen = _ink_cell_strokes(ink, aligned, cell)
    if pen:
        strokes = _ink_units(
            _ink_to_crop(pen, aligned, cell, y_offset), frame or (0, standard_height, standard_width), cv2, np
        )
    else:
        strokes = _trace_skeleton(clean, cv2, np, skeletonize, frame, allow_dots=small)
    if not strokes:
        return None, "VECTORIZATION_FAILED"
    min_x = min(point["x"] for stroke in strokes for point in stroke["points"])
    max_x = max(point["x"] for stroke in strokes for point in stroke["points"])
    min_y = min(point["y"] for stroke in strokes for point in stroke["points"])
    max_y = max(point["y"] for stroke in strokes for point in stroke["points"])
    advance = min(1200.0, max(260.0, max_x - min_x + 120.0))
    return {
        "unicodeSequence": cell.character,
        "advanceWidth": round(advance, 3),
        "boundingBox": {"minX": round(min_x, 3), "minY": round(min_y, 3), "maxX": round(max_x, 3), "maxY": round(max_y, 3)},
        "variants": [{"id": "default", "strokes": strokes}],
    }, None


# Entry of a joined letter: a stroke end within this distance (horizontally)
# of the baseline mark on the left of the cursive cell. Exit: the rightmost
# stroke end. Both lie in a band from the baseline up to the x-height.
CURSIVE_ANCHOR_RADIUS_MM = 6.0
CURSIVE_ANCHOR_BAND_MM = 3.0
CURSIVE_MIN_SPAN_MM = 3.0
# Widest joined letter with its entry and exit strokes: real capitals «Ю»,
# «Ө», «Щ» reach 33 mm, a HW-SFF-6.0 middle form spans the 36 mm between
# its marks; a row of even three letters is wider than 42 mm.
CURSIVE_MAX_WIDTH_MM = 40.0


# HW-SFF-7.0-C anchors: a stroke end within this share of the letter's
# width from its left (lead-in) or right (tail) edge, at least this far.
FREE_ANCHOR_SHARE = 0.3
FREE_ANCHOR_MIN_MM = 2.0
# Capitals never joined to the next letter (cursive.ts NON_CONNECTING_CAPITALS).
NON_JOINING_CAPITALS = frozenset("ГТ")


def _exit_stroke_last(strokes: list[dict[str, Any]], exit_point: dict[str, float]) -> list[dict[str, Any]]:
    """A capital joins the next letter from where its pen ends: the stroke
    that reaches the exit (the right leg of «П», written before or after the
    bar) is written last and ends there, so the join leaves from it."""
    def distance(point: dict[str, float]) -> float:
        return (point["x"] - exit_point["x"]) ** 2 + (point["y"] - exit_point["y"]) ** 2

    best = min(
        range(len(strokes)),
        key=lambda index: min(distance(strokes[index]["points"][0]), distance(strokes[index]["points"][-1])),
    )
    stroke = strokes[best]
    if distance(stroke["points"][0]) < distance(stroke["points"][-1]):
        stroke = {**stroke, "points": list(reversed(stroke["points"]))}
    return [other for index, other in enumerate(strokes) if index != best] + [stroke]


def _mark_inset_mm(cell: Any) -> float:
    """Distance of the join marks from the cell edge (HW-SFF-6.0 cells are small)."""
    return CURSIVE_MARK_INSET_MM if cell.form == FORM_LEGACY else FORM_MARK_INSET_MM


# Print cell geometry: cursive glyphs share its frame (scale and baseline).
PRINT_CELL_HEIGHT_MM = 33.0
PRINT_BASELINE_MM = 24.0


def _print_crop_width_px(aligned: Any) -> int:
    """Width of a print-cell crop: cursive x units use the same scale."""
    pixels_per_mm_x = aligned.shape[1] / PAGE_WIDTH_MM
    return int((34.0 - 2 * 2.2) * pixels_per_mm_x)


def _print_frame(aligned: Any, cell: Any, y_offset: int, scale: float = 1.0) -> tuple[int, int, int]:
    """(y offset, height, width) in pixels that map a crop of `cell` into the
    print-cell frame: the same mm per font unit (times `scale`) and the
    baseline at the same height in font units, whatever the cell size."""
    pixels_per_mm_y = aligned.shape[0] / PAGE_HEIGHT_MM
    frame_height = (PRINT_CELL_HEIGHT_MM - STANDARD_TOP_INSET_MM - STANDARD_BOTTOM_INSET_MM) * pixels_per_mm_y / scale
    baseline_share = (PRINT_BASELINE_MM - STANDARD_TOP_INSET_MM) / (
        PRINT_CELL_HEIGHT_MM - STANDARD_TOP_INSET_MM - STANDARD_BOTTOM_INSET_MM
    )
    baseline_px = y_offset + (cell.baseline_mm - STANDARD_TOP_INSET_MM) * pixels_per_mm_y
    return (
        int(round(baseline_px - baseline_share * frame_height)),
        int(round(frame_height)),
        int(round(_print_crop_width_px(aligned) / scale)),
    )


def _skeleton_endpoints(mask: Any, np: Any, skeletonize: Any) -> list[tuple[int, int]]:
    skeleton = skeletonize(mask > 0)
    pixels = {tuple(map(int, point)) for point in np.argwhere(skeleton)}
    endpoints = []
    for y, x in pixels:
        neighbours = sum(
            (y + dy, x + dx) in pixels for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx
        )
        if neighbours == 1:
            endpoints.append((y, x))
    return sorted(endpoints)


def _extract_cursive(
    aligned: Any, cell: Any, cv2: Any, np: Any, skeletonize: Any, ink: PageInk | None = None
) -> tuple[dict[str, Any] | None, str | None]:
    """Joined («пропись») form of a letter with its entry and exit anchors."""
    read = _read_cell(aligned, cell, cv2, np, False, CURSIVE_BOTTOM_INSET_MM)
    if read is None:
        return None, "CELL_OUTSIDE_PAGE"
    clean, kept_components, y_offset, standard_height, standard_width = read
    ys, xs = np.nonzero(clean)
    if kept_components > 8:
        return None, "TOO_MANY_OBJECTS"
    if xs.size == 0 or int(np.count_nonzero(clean)) < standard_height * standard_width * 0.002:
        return None, "EMPTY_CELL"
    if (ys.max() - ys.min() + 1) / standard_height < 0.08:
        return None, "GLYPH_TOO_SMALL"
    if ys.max() >= clean.shape[0] - 1:
        return None, "GLYPH_TOUCHES_BORDER"
    pixels_per_mm_y = aligned.shape[0] / PAGE_HEIGHT_MM
    free = cell.form == FORM_FREE
    x_height_mm = SEVEN_X_HEIGHT_MM if free else CURSIVE_X_HEIGHT_MM
    # A cell lower than a print cell (HW-SFF-6.0/7.0) is mapped into the
    # print frame: same height in mm per font unit, baselines at the same
    # place. HW-SFF-7.0-C letters are written notebook-sized (a 5 mm guide
    # instead of 7 mm): they are scaled to the size of earlier templates.
    frame = _print_frame(aligned, cell, y_offset, x_height_mm / CURSIVE_X_HEIGHT_MM)
    frame_offset, frame_height, print_width = frame
    pen = _ink_cell_strokes(ink, aligned, cell)
    pen_crop = _ink_to_crop(pen, aligned, cell, y_offset) if pen else []
    strokes = _ink_units(pen_crop, frame, cv2, np) if pen_crop else _trace_skeleton(clean, cv2, np, skeletonize, frame)
    if not strokes:
        return None, "VECTORIZATION_FAILED"
    pixels_per_mm_x = aligned.shape[1] / PAGE_WIDTH_MM
    pixels_per_mm_y = aligned.shape[0] / PAGE_HEIGHT_MM
    # One letter with its connecting strokes, not a word: a row of the same
    # letter would become the glyph and be written for every single letter.
    if (xs.max() - xs.min() + 1) / pixels_per_mm_x > CURSIVE_MAX_WIDTH_MM:
        return None, "CURSIVE_TOO_WIDE"
    baseline_y = y_offset + (cell.baseline_mm - STANDARD_TOP_INSET_MM) * pixels_per_mm_y
    entry_mark_x = (_mark_inset_mm(cell) - 2.2) * pixels_per_mm_x
    # Joins run on the baseline or, after «о», «в», at the x-height.
    band = CURSIVE_ANCHOR_BAND_MM * (x_height_mm / CURSIVE_X_HEIGHT_MM)
    band_top = baseline_y - (x_height_mm + band) * pixels_per_mm_y
    band_bottom = baseline_y + band * pixels_per_mm_y
    # where the pen landed and lifted: (y, x) like the ends of the skeleton
    ends = (
        [(int(round(y)), int(round(x))) for stroke in pen_crop for x, y in (stroke[0], stroke[-1])]
        if pen_crop
        else _skeleton_endpoints(clean, np, skeletonize)
    )
    endpoints = [point for point in ends if band_top <= point[0] <= band_bottom]
    form = cell.form
    entry = None
    exit_point = None
    if free:
        # Written as inside a word, without marks: the lead-in is the stroke
        # end at the left near the baseline, the tail the stroke end at the
        # right (on the baseline, or at the x-height after «о», «в»).
        # A letter written without one simply does not join on that side.
        left, right = int(xs.min()), int(xs.max())
        reach = max((right - left) * FREE_ANCHOR_SHARE, FREE_ANCHOR_MIN_MM * pixels_per_mm_x)
        lower = baseline_y - x_height_mm * 0.6 * pixels_per_mm_y
        if cell.character.islower():
            entry = min(
                (point for point in endpoints if point[1] <= left + reach and point[0] >= lower),
                key=lambda point: point[1],
                default=None,
            )
        if cell.character not in NON_JOINING_CAPITALS:
            exit_point = max(
                (point for point in endpoints if point[1] >= right - reach),
                key=lambda point: point[1],
                default=None,
            )
        if entry is not None and exit_point is not None and exit_point[1] - entry[1] < CURSIVE_MIN_SPAN_MM * pixels_per_mm_x:
            exit_point = None
    elif has_entry(form):
        # Entry: the leftmost stroke end that starts at the left baseline mark.
        entry = min(
            (point for point in endpoints if abs(point[1] - entry_mark_x) <= CURSIVE_ANCHOR_RADIUS_MM * pixels_per_mm_x),
            key=lambda point: point[1],
            default=None,
        )
        if entry is None:
            return None, "CURSIVE_ANCHOR_MISSING"
    if not free and has_exit(form):
        # Exit: the rightmost stroke end — the tail towards the next letter.
        exit_point = max(endpoints, key=lambda point: point[1], default=None)
        start_x = entry[1] if entry is not None else int(xs.min())
        if exit_point is None or exit_point[1] - start_x < CURSIVE_MIN_SPAN_MM * pixels_per_mm_x:
            return None, "CURSIVE_ANCHOR_MISSING"

    def to_units(point: tuple[int, int]) -> dict[str, float]:
        y, x = point
        return {
            "x": round(float(x) / max(print_width - 1, 1) * UNITS_PER_EM, 3),
            "y": round(float(y - frame_offset) / max(frame_height - 1, 1) * UNITS_PER_EM, 3),
        }

    anchors: dict[str, Any] = {}
    if entry is not None:
        anchors["entry"] = to_units(entry)
    if exit_point is not None:
        anchors["exit"] = to_units(exit_point)
    if form == FORM_FREE:
        anchors["form"] = FORM_FREE
    elif form != FORM_LEGACY:
        # a capital written alone starts a word like an initial form
        anchors["form"] = FORM_INITIAL if form == FORM_ALONE else form
    if "exit" in anchors and cell.character.isupper():
        strokes = _exit_stroke_last(strokes, anchors["exit"])
    return {
        "unicodeSequence": cell.character,
        "strokes": strokes,
        "cursive": anchors,
    }, None


# Lowercase letters without ascenders or descenders: their height is the
# x-height of the hand (print Latin and «пропись» Cyrillic).
PRINT_X_HEIGHT_LETTERS = "acemnorsuvwxz"
CURSIVE_X_HEIGHT_LETTERS = "аеиимнопстш"
# Baseline of the print frame in font units ((24 - 7) / 23.8 of the em).
PRINT_BASELINE_UNITS = (PRINT_BASELINE_MM - STANDARD_TOP_INSET_MM) / (
    PRINT_CELL_HEIGHT_MM - STANDARD_TOP_INSET_MM - STANDARD_BOTTOM_INSET_MM
) * UNITS_PER_EM


def _median_height(shapes: list[list[dict[str, Any]]]) -> float | None:
    heights = sorted(
        max(point["y"] for stroke in strokes for point in stroke["points"])
        - min(point["y"] for stroke in strokes for point in stroke["points"])
        for strokes in shapes
        if strokes
    )
    return heights[len(heights) // 2] if heights else None


def _match_print_to_cursive(glyphs: list[dict[str, Any]], cursive: list[dict[str, Any]]) -> None:
    """A «пропись» blank: print characters are written in roomy cells and come
    out larger than the notebook-sized joined letters. In one line of text
    a formula would tower over the words, so the print glyphs are scaled
    (around the baseline) to the x-height of the joined writing."""
    print_height = _median_height(
        [variant["strokes"] for glyph in glyphs if glyph["unicodeSequence"] in PRINT_X_HEIGHT_LETTERS for variant in glyph["variants"][:1]]
    )
    cursive_height = _median_height(
        [form["strokes"] for form in cursive if form["unicodeSequence"] in CURSIVE_X_HEIGHT_LETTERS]
    )
    if print_height is None or cursive_height is None or print_height <= 0:
        return
    ratio = cursive_height / print_height
    if not 0.4 <= ratio <= 2.5 or abs(ratio - 1) < 0.05:
        return

    def scaled(point: dict[str, float]) -> dict[str, float]:
        return {
            "x": round(point["x"] * ratio, 3),
            "y": round(PRINT_BASELINE_UNITS + (point["y"] - PRINT_BASELINE_UNITS) * ratio, 3),
        }

    for glyph in glyphs:
        for variant in glyph["variants"]:
            variant["strokes"] = [{**stroke, "points": [scaled(point) for point in stroke["points"]]} for stroke in variant["strokes"]]
        box = glyph["boundingBox"]
        low, high = scaled({"x": box["minX"], "y": box["minY"]}), scaled({"x": box["maxX"], "y": box["maxY"]})
        glyph["boundingBox"] = {"minX": low["x"], "minY": low["y"], "maxX": high["x"], "maxY": high["y"]}
        glyph["advanceWidth"] = round(min(1200.0, max(120.0, glyph["advanceWidth"] * ratio)), 3)


# The medial form (or the only form of a capital) keeps the id «cursive».
FORM_ORDER = {FORM_MEDIAL: 0, FORM_INITIAL: 1, FORM_FINAL: 2}


# Joined small letters whose body hangs from the x-height: a loop or a
# tail below the line. They are lined up by the top of their body.
CURSIVE_DESCENDER_LETTERS = "дзруцщңүҗҳ"
# «ф» reaches above and below: it keeps its place.
CURSIVE_UNLEVELED_LETTERS = "ф"
# Ink this far into a letter from its bottom (top) is its foot (shoulder).
LEVEL_PERCENTILE = 5.0
# A letter is never moved further than this (font units): beyond it the
# sample is not a letter written off the line.
LEVEL_MAX_SHIFT_UNITS = 150.0


def _ink_percentile(strokes: list[dict[str, Any]], share: float) -> float:
    values = sorted(point["y"] for stroke in strokes for point in stroke["points"])
    index = min(len(values) - 1, max(0, int(round(share / 100.0 * (len(values) - 1)))))
    return values[index]


def _level_cursive(cursive: list[dict[str, Any]]) -> None:
    """Lines up the joined small letters. Each sample stands where the
    client put it in its cell, a little above or below the guide line; in
    a word the letters then hop up and down far more than in the client's
    own writing (the words page). Letters standing on the line are moved so
    their feet share one line, letters hanging from the x-height so their
    shoulders share one: the medians of the x-height letters. The joins
    move with their letter."""
    feet = [
        _ink_percentile(form["strokes"], 100.0 - LEVEL_PERCENTILE)
        for form in cursive
        if form["unicodeSequence"] in CURSIVE_X_HEIGHT_LETTERS and form["strokes"]
    ]
    shoulders = [
        _ink_percentile(form["strokes"], LEVEL_PERCENTILE)
        for form in cursive
        if form["unicodeSequence"] in CURSIVE_X_HEIGHT_LETTERS and form["strokes"]
    ]
    if not feet:
        return
    foot = sorted(feet)[len(feet) // 2]
    shoulder = sorted(shoulders)[len(shoulders) // 2]
    for form in cursive:
        character = form["unicodeSequence"]
        if not form["strokes"] or not character.islower() or character in CURSIVE_UNLEVELED_LETTERS:
            continue
        if character in CURSIVE_DESCENDER_LETTERS:
            shift = shoulder - _ink_percentile(form["strokes"], LEVEL_PERCENTILE)
        else:
            shift = foot - _ink_percentile(form["strokes"], 100.0 - LEVEL_PERCENTILE)
        if abs(shift) > LEVEL_MAX_SHIFT_UNITS or shift == 0:
            continue
        form["strokes"] = [
            {**stroke, "points": [{"x": point["x"], "y": round(point["y"] + shift, 3)} for point in stroke["points"]]}
            for stroke in form["strokes"]
        ]
        for anchor in ("entry", "exit"):
            if anchor in form["cursive"]:
                point = form["cursive"][anchor]
                form["cursive"][anchor] = {"x": point["x"], "y": round(point["y"] + shift, 3)}


# Slant of writing: the direction of its steep pieces (rising more than
# this times their run), as an angle from the vertical, positive to the right.
SLANT_STEEPNESS = 1.5
# The joined letters lean like the client's words only within this (degrees):
# beyond it the words page is not read right.
LEAN_MAX_DEGREES = 10.0
# A smaller difference is not corrected.
LEAN_MIN_DEGREES = 1.0


def _slant_degrees(strokes: list[Any], step: float, np: Any) -> float | None:
    """Median slant (degrees, positive to the right) of the steep pieces of `strokes` (y down)."""
    angles = []
    for stroke in strokes:
        pieces = np.diff(_resample(np.asarray(stroke, dtype=float), step, np), axis=0)
        pieces = pieces[np.abs(pieces[:, 1]) > SLANT_STEEPNESS * np.abs(pieces[:, 0])]
        if len(pieces):
            pieces = pieces * np.where(pieces[:, 1:2] > 0, -1.0, 1.0)  # all pointing up the sheet
            angles.append(np.degrees(np.arctan2(pieces[:, 0], -pieces[:, 1])))
    return float(np.median(np.concatenate(angles))) if angles else None


def _lean_cursive(cursive: list[dict[str, Any]], words: list[Any], np: Any) -> None:
    """The joined letters lean as the client's words do. A letter written
    alone in its cell stands straighter than the same letter in the run of
    a word; the words page shows the lean of the client's writing. The
    letters are sheared around the line they stand on, joins included."""
    if not words:
        return
    target = _slant_degrees(words, 0.3, np)
    lowercase = [form["strokes"] for form in cursive if form["unicodeSequence"].islower() and form["strokes"]]
    current = _slant_degrees(
        [[(point["x"], point["y"]) for point in stroke["points"]] for strokes in lowercase for stroke in strokes],
        0.3 * UNITS_PER_EM / 25.0,
        np,
    )
    if target is None or current is None:
        return
    lean = target - current
    if not LEAN_MIN_DEGREES <= abs(lean) <= LEAN_MAX_DEGREES:
        return
    feet = [
        _ink_percentile(form["strokes"], 100.0 - LEVEL_PERCENTILE)
        for form in cursive
        if form["unicodeSequence"] in CURSIVE_X_HEIGHT_LETTERS and form["strokes"]
    ]
    if not feet:
        return
    line = sorted(feet)[len(feet) // 2]
    shear = math.tan(math.radians(lean))

    def leant(point: dict[str, float]) -> dict[str, float]:
        return {"x": round(point["x"] + (line - point["y"]) * shear, 3), "y": point["y"]}

    for form in cursive:
        form["strokes"] = [{**stroke, "points": [leant(point) for point in stroke["points"]]} for stroke in form["strokes"]]
        for anchor in ("entry", "exit"):
            if anchor in form["cursive"]:
                form["cursive"][anchor] = leant(form["cursive"][anchor])



# HW-SFF-7.1 words page: the letters as the client writes them inside a
# word. A letter written alone in its cell is often not the letter of the
# client's running hand («л» stands as a narrow spike in its cell, inside a
# word it is a wide «ʌ» with a slanted leg), and the compiler would only
# repeat the cell. Each written word is matched with the same word built
# from the cell letters (dynamic time warping along the pen path), cut into
# its letters at the middle of the joins, and every letter that comes out
# about the size of its cell letter becomes one more sample of the letter.
WORD_LETTER_STEP_CORE = 0.05
WORD_LETTER_MIN_SIZE = 0.6
WORD_LETTER_MAX_SIZE = 1.6
WORD_LETTER_MAX_COST = 0.35
WORD_LETTER_JOIN_UNITS = 40.0
WORD_LETTER_X_WEIGHT = 0.35
# a glyph holds at most 8 variants (MAX_VARIANTS_PER_GLYPH of the compiler)
MAX_GLYPH_VARIANTS = 8
# Letters of legs and strokes only. An oval (а, о, б, в, д, ю, я, ф…) is
# closed where the next join leaves it: cut at the join, it comes out open.
# «н» and «к» cross or break off their legs between the joins and lose
# the crossing in the cut: they come out as «и».
WORD_LETTER_SET = frozenset("гийлмптцчшщ")
WORD_LETTER_DIRECTION_WEIGHT = 0.5


def _word_letter_forms(
    cursive: list[dict[str, Any]], rows: list[list[Any]], core_units: float, np: Any
) -> list[dict[str, Any]]:
    """Joined-letter samples cut from the written words: one list of pen
    strokes (mm, writing order) per row of `WORD_LINES`."""
    first: dict[str, dict[str, Any]] = {}
    for form in cursive:
        first.setdefault(form["unicodeSequence"], form)
    feet = [_ink_percentile(form["strokes"], 100.0 - LEVEL_PERCENTILE) for form in first.values() if form["unicodeSequence"] in CURSIVE_X_HEIGHT_LETTERS and form["strokes"]]
    if not feet or core_units <= 0:
        return []
    foot = sorted(feet)[len(feet) // 2]
    forms: list[dict[str, Any]] = []
    for strokes, text in zip(rows, WORD_LINES):
        strokes = [stroke for stroke in strokes if len(stroke) > 1]
        if not strokes:
            continue
        points = np.vstack([_resample(stroke, WORD_RESAMPLE_MM, np) for stroke in strokes])
        core = _core_height(points, np)
        body = _body_height(points, core, np) if core > 0 else 0.0
        if body <= 0:
            continue
        scale = core_units / body
        spans = sorted((float(stroke[:, 0].min()), float(stroke[:, 0].max()), index) for index, stroke in enumerate(strokes))
        words = [[spans[0][0], spans[0][1], [spans[0][2]]]]
        for left, right, index in spans[1:]:
            if left - words[-1][1] > WORD_SPLIT_CORE * core:
                words.append([left, right, [index]])
            else:
                words[-1][1] = max(words[-1][1], right)
                words[-1][2].append(index)
        texts = text.split()
        if len(words) != len(texts):
            continue
        for (_, _, indices), word in zip(words, texts):
            written = [strokes[index] * scale for index in sorted(indices)]
            forms.extend(_cut_word(written, word, first, core_units, foot, np))
    # room left in each glyph: its print variant and its cell forms come first
    room: dict[str, int] = {}
    for form in cursive:
        character = form["unicodeSequence"]
        room[character] = room.get(character, MAX_GLYPH_VARIANTS - 1) - 1
    kept = []
    for form in forms:
        character = form["unicodeSequence"]
        if room.get(character, 0) > 0:
            room[character] -= 1
            kept.append(form)
    return kept


def _directions(points: Any, np: Any) -> Any:
    """Unit direction of the pen at each point, scaled to `WORD_LETTER_DIRECTION_WEIGHT`."""
    step = np.gradient(points[:, :2], axis=0) if len(points) > 1 else np.zeros((len(points), 2))
    length = np.maximum(np.hypot(step[:, 0], step[:, 1]), 1e-9)[:, None]
    return step / length * WORD_LETTER_DIRECTION_WEIGHT


def _cursive_core_units(cursive: list[dict[str, Any]], np: Any) -> float:
    """Body height (font units) of the joined lowercase letters, as `_glyph_core_units` measures it."""
    heights = []
    seen: set[str] = set()
    for form in cursive:
        character = form["unicodeSequence"]
        if character not in CURSIVE_X_HEIGHT_LETTERS or character in seen or not form["strokes"]:
            continue
        seen.add(character)
        lines = [np.array([(point["x"], point["y"]) for point in stroke["points"]], dtype=float) for stroke in form["strokes"]]
        points = np.vstack([_resample(line, WORD_RESAMPLE_MM * UNITS_PER_EM / 25.0, np) for line in lines if len(line)])
        low, high = np.percentile(points[:, 1], [BODY_LOW_PERCENTILE, BODY_HIGH_PERCENTILE])
        heights.append(float(high - low))
    return float(np.median(heights)) if heights else 0.0


def _cut_word(
    written: list[Any], word: str, first: dict[str, dict[str, Any]], core_units: float, foot: float, np: Any
) -> list[dict[str, Any]]:
    """The letters of one written word (font units, writing order)."""
    if not word.islower() or any(character not in first for character in word):
        return []
    length = lambda line: float(np.hypot(*np.diff(line, axis=0).T).sum()) if len(line) > 1 else 0.0
    marks = [line for line in written if length(line) <= 0.6 * core_units]
    path_lines = [line for line in written if length(line) > 0.6 * core_units]
    if not path_lines:
        return []
    step = WORD_LETTER_STEP_CORE * core_units
    path = np.vstack([_resample(line, step, np) for line in path_lines])
    # the same word from the cell letters, each point labelled with its letter
    reference: list[Any] = []
    labels: list[float] = []
    previous = None
    for index, character in enumerate(word):
        form = first[character]
        lines = [np.array([(point["x"], point["y"]) for point in stroke["points"]], dtype=float) for stroke in form["strokes"]]
        # the pen path of the letter: its long strokes in writing order, as in the written word
        long_lines = [line for line in lines if length(line) > 0.6 * core_units] or [max(lines, key=length)]
        main = np.vstack(long_lines)
        entry = form["cursive"].get("entry")
        start_x = entry["x"] if entry is not None else float(main[:, 0].min())
        shift = previous[0] + WORD_LETTER_JOIN_UNITS - start_x if previous is not None else -float(main[:, 0].min())
        letter = main + (shift, 0.0)
        if previous is not None:
            join = np.linspace(previous, letter[0], 6)[1:-1]
            reference.extend(join)
            labels.extend([index - 0.5] * len(join))
        resampled = np.vstack([_resample(line + (shift, 0.0), step, np) for line in long_lines])
        reference.extend(resampled)
        labels.extend([float(index)] * len(resampled))
        exit_point = form["cursive"].get("exit")
        previous = np.array((exit_point["x"] + shift, exit_point["y"])) if exit_point is not None else letter[-1]
    reference_points = np.array(reference)
    # both words from their left edge and their line, the cell word as wide as the written one
    base_written = float(np.percentile(path[:, 1], 80))
    base_reference = float(np.percentile(reference_points[:, 1], 80))
    a = np.column_stack([(path[:, 0] - path[:, 0].min()) / core_units, (path[:, 1] - base_written) / core_units])
    b = np.column_stack([(reference_points[:, 0] - reference_points[:, 0].min()) / core_units, (reference_points[:, 1] - base_reference) / core_units])
    b[:, 0] *= a[:, 0].max() / max(float(b[:, 0].max()), 1e-6)
    # a letter of the word can be much wider or narrower than its cell
    # letter: the match leans on the height and the direction of the pen,
    # where along the word only keeps it from jumping between letters
    a = np.column_stack([a[:, 0] * WORD_LETTER_X_WEIGHT, a[:, 1], _directions(a, np)])
    b = np.column_stack([b[:, 0] * WORD_LETTER_X_WEIGHT, b[:, 1], _directions(b, np)])
    n, m = len(a), len(b)
    distance = np.sqrt(((a[:, None, :] - b[None, :, :]) ** 2).sum(-1))
    cost = np.full((n + 1, m + 1), np.inf)
    cost[0, 0] = 0.0
    for i in range(1, n + 1):
        row = distance[i - 1]
        for j in range(1, m + 1):
            cost[i, j] = row[j - 1] + min(cost[i - 1, j], cost[i, j - 1], cost[i - 1, j - 1])
    matched: list[list[int]] = [[] for _ in range(n)]
    local: list[list[float]] = [[] for _ in range(n)]
    i, j = n, m
    while i > 0 and j > 0:
        matched[i - 1].append(j - 1)
        local[i - 1].append(float(distance[i - 1, j - 1]))
        move = int(np.argmin([cost[i - 1, j - 1], cost[i - 1, j], cost[i, j - 1]]))
        if move == 0:
            i, j = i - 1, j - 1
        elif move == 1:
            i -= 1
        else:
            j -= 1
    label_of = np.array([float(np.median([labels[q] for q in matched[t]])) if matched[t] else 0.0 for t in range(n)])
    error_of = np.array([float(np.mean(local[t])) if local[t] else 1.0 for t in range(n)])
    # a letter runs from the middle of the join before it to the middle of the join after it
    forms: list[dict[str, Any]] = []
    for index, character in enumerate(word):
        inside = np.flatnonzero(np.abs(label_of - index) < 0.5)
        if character not in WORD_LETTER_SET or len(inside) < 4:
            continue
        own = path[inside[0] : inside[-1] + 1]
        if np.any(np.hypot(*np.diff(own, axis=0).T) > 3 * step):
            continue  # the pen was lifted inside the letter: not one line
        if float(error_of[inside].mean()) > WORD_LETTER_MAX_COST:
            continue
        cell_points = np.vstack([np.array([(point["x"], point["y"]) for point in stroke["points"]], dtype=float) for stroke in first[character]["strokes"]])
        size_ok = all(
            WORD_LETTER_MIN_SIZE <= float(np.ptp(own[:, axis])) / max(float(np.ptp(cell_points[:, axis])), 1.0) <= WORD_LETTER_MAX_SIZE
            for axis in (0, 1)
        )
        if not size_ok:
            continue
        left, right = float(own[:, 0].min()), float(own[:, 0].max())
        extra = [mark for mark in marks if left <= float(mark[:, 0].mean()) <= right]
        if len(extra) != len(first[character]["strokes"]) - 1:
            continue  # its dots or breve were not found, or a stray mark came with it
        # the letter stands where the cell letters stand
        offset = (float(cell_points[:, 0].min()) - left, foot - base_written)
        to_font = lambda line: [{"x": round(float(x + offset[0]), 3), "y": round(float(y + offset[1]), 3)} for x, y in line]
        strokes = [{"points": to_font(own), "closed": False}] + [{"points": to_font(mark), "closed": False} for mark in extra]
        start, end = strokes[0]["points"][0], strokes[0]["points"][-1]
        if end["x"] <= start["x"]:
            continue  # a join runs left to right: the cut is not one letter
        forms.append(
            {
                "unicodeSequence": character,
                "strokes": strokes,
                "cursive": {"entry": dict(start), "exit": dict(end), "form": FORM_FREE},
            }
        )
    return forms


def _attach_cursive(glyphs: list[dict[str, Any]], cursive: list[dict[str, Any]]) -> None:
    """Adds the joined forms as extra variants of the print glyph."""
    by_character = {glyph["unicodeSequence"]: glyph for glyph in glyphs}
    ordered = sorted(cursive, key=lambda form: FORM_ORDER.get(form["cursive"].get("form", FORM_MEDIAL), 0))
    for form in ordered:
        glyph = by_character.get(form["unicodeSequence"])
        if glyph is None:
            # HW-SFF-7.0-C: the letter exists only in joined writing; print
            # text writes it with that form, unjoined.
            points = [point for stroke in form["strokes"] for point in stroke["points"]]
            min_x = min(point["x"] for point in points)
            max_x = max(point["x"] for point in points)
            glyph = {
                "unicodeSequence": form["unicodeSequence"],
                "advanceWidth": round(min(1200.0, max(260.0, max_x - min_x + 120.0)), 3),
                "boundingBox": {
                    "minX": round(min_x, 3),
                    "minY": round(min(point["y"] for point in points), 3),
                    "maxX": round(max_x, 3),
                    "maxY": round(max(point["y"] for point in points), 3),
                },
                "variants": [],
            }
            glyphs.append(glyph)
            by_character[form["unicodeSequence"]] = glyph
        taken = sum(1 for variant in glyph["variants"] if "cursive" in variant)
        suffix = form["cursive"].get("form", str(taken))
        if suffix == FORM_FREE:
            suffix = str(taken + 1)  # samples of one form: cursive, cursive-2
        variant_id = "cursive" if taken == 0 else f"cursive-{suffix}"
        glyph["variants"].append({"id": variant_id, "strokes": form["strokes"], "cursive": form["cursive"]})


# Capitals whose cursive form never joins the next letter (mirrors
# NON_CONNECTING_CAPITALS of the compiler's cursive.ts).
PREVIEW_NON_CONNECTING_CAPITALS = frozenset("ГПТ")
CURSIVE_LETTER_SET = frozenset(all_cursive_characters())


# Mirrors cursive.ts of the compiler: the joined form for a letter's place
# in a word, and the letter as written — its connections squeezed short.
LEAD_IN_MAX_EM = 0.06
TAIL_MAX_EM = 0.04
JOIN_GAP_EM = 0.02
JOIN_SLOPE_RATIO = 0.6
MIN_SLOPE_RATIO = 0.5
COLUMN_STEP_EM = 0.005


def _cursive_forms(glyph: dict[str, Any] | None) -> list[dict[str, Any]]:
    if glyph is None:
        return []
    return [variant for variant in glyph["variants"] if "cursive" in variant]


def _cursive_form(glyph: dict[str, Any] | None, join_previous: bool, join_next: bool) -> dict[str, Any] | None:
    forms = _cursive_forms(glyph)
    if not forms:
        return None
    wanted = ("medial" if join_next else "final") if join_previous else "initial"

    def find(form: str) -> dict[str, Any] | None:
        return next((variant for variant in forms if variant["cursive"].get("form", "medial") == form), None)

    return (
        find(wanted)
        or (find("final") if wanted == "initial" and not join_next else None)
        or find("medial")
        or forms[0]
    )


def _crossings(strokes: list[dict[str, Any]], x: float) -> int:
    count = 0
    for stroke in strokes:
        points = stroke["points"] + ([stroke["points"][0]] if stroke["closed"] else [])
        for a, b in zip(points, points[1:]):
            if (x == a["x"]) if a["x"] == b["x"] else (min(a["x"], b["x"]) <= x < max(a["x"], b["x"])):
                count += 1
    return count


def _connection_height(strokes: list[dict[str, Any]], anchor: dict[str, float], inner: float) -> float:
    low, high = min(anchor["x"], inner), max(anchor["x"], inner)
    ys = [anchor["y"]] + [point["y"] for stroke in strokes for point in stroke["points"] if low < point["x"] < high]
    near = inner + (-1e-6 if anchor["x"] < inner else 1e-6)
    crossing = []
    for stroke in strokes:
        points = stroke["points"] + ([stroke["points"][0]] if stroke["closed"] else [])
        for a, b in zip(points, points[1:]):
            if a["x"] != b["x"] and min(a["x"], b["x"]) <= near <= max(a["x"], b["x"]):
                crossing.append(a["y"] + (near - a["x"]) / (b["x"] - a["x"]) * (b["y"] - a["y"]))
    if len(crossing) == 1:
        ys.append(crossing[0])
    return max(ys) - min(ys)


def _written_form(variant: dict[str, Any]) -> dict[str, Any]:
    """{strokes, entry?, exit?}: connections drawn to the cell marks become
    short joins; the body of the letter keeps its shape."""
    entry = variant["cursive"].get("entry")
    exit_point = variant["cursive"].get("exit")
    strokes = variant["strokes"]
    xs = [point["x"] for stroke in strokes for point in stroke["points"]]
    if not xs:
        return {"strokes": strokes, "entry": entry, "exit": exit_point}
    min_x, max_x = min(xs), max(xs)
    step = COLUMN_STEP_EM * UNITS_PER_EM
    entry_end = min_x
    if entry is not None:
        entry_end = entry["x"] + step
        while entry_end < max_x and _crossings(strokes, entry_end) <= 1:
            entry_end += step
    exit_start = max_x
    if exit_point is not None:
        exit_start = exit_point["x"] - step
        while exit_start > min_x and _crossings(strokes, exit_start) <= 1:
            exit_start -= step
    ranges: list[tuple[str, float, float, float]] = []
    single_line = entry_end >= max_x or exit_start <= min_x or entry_end >= exit_start
    if not single_line and entry is not None:
        width = max(LEAD_IN_MAX_EM * UNITS_PER_EM, MIN_SLOPE_RATIO * _connection_height(strokes, entry, entry_end))
        if entry_end - entry["x"] > width:
            ranges.append(("entry", entry["x"], entry_end, width))
    if not single_line and exit_point is not None:
        width = max(TAIL_MAX_EM * UNITS_PER_EM, MIN_SLOPE_RATIO * _connection_height(strokes, exit_point, exit_start))
        if exit_point["x"] - exit_start > width:
            ranges.append(("exit", exit_start, exit_point["x"], width))
    if not ranges:
        return {"strokes": strokes, "entry": entry, "exit": exit_point}

    def map_x(x: float) -> float:
        mapped = x
        for kind, low, high, width in ranges:
            scale = width / (high - low)
            if kind == "entry":
                if x <= low:
                    mapped += high - width - low
                elif x < high:
                    mapped = high - (high - x) * scale
            elif x >= high:
                mapped -= high - low - width
            elif x > low:
                mapped = low + (x - low) * scale
        return mapped

    def move(point: dict[str, float] | None) -> dict[str, float] | None:
        return None if point is None else {"x": map_x(point["x"]), "y": point["y"]}

    return {
        "strokes": [{**stroke, "points": [move(point) for point in stroke["points"]]} for stroke in strokes],
        "entry": move(entry),
        "exit": move(exit_point),
    }


def _connects(previous: str, following: str) -> bool:
    return (
        previous in CURSIVE_LETTER_SET
        and following in CURSIVE_LETTER_SET
        and previous not in PREVIEW_NON_CONNECTING_CAPITALS
        and following == following.lower()
    )


# Mirrors the compiler: a print letter stands by its ink, not by its
# template cell (the cell is far wider than the letter).
PRINT_LETTER_GAP_UNITS = 70.0


def _print_ink(glyph: dict[str, Any]) -> tuple[float, float]:
    box = glyph.get("boundingBox") or {}
    return float(box.get("minX", 0.0)), float(box.get("maxX", glyph["advanceWidth"]))


def _draw_print_line(draw: Any, glyphs: dict[str, Any], line: str, cursor_y: float, scale: float, width: int) -> float:
    cursor_x = 55.0
    for character in line:
        if character.isspace():
            cursor_x += 55
            continue
        glyph = glyphs.get(character)
        if glyph is None:
            continue
        ink_left, ink_right = _print_ink(glyph)
        origin = cursor_x - ink_left * scale
        for stroke in _print_variant(glyph)["strokes"]:
            points = [(origin + point["x"] * scale, cursor_y + point["y"] * scale) for point in stroke["points"]]
            if len(points) >= 2:
                draw.line(points, fill=(20, 45, 110), width=3, joint="curve")
        cursor_x += (ink_right - ink_left + PRINT_LETTER_GAP_UNITS) * scale
        if cursor_x > width - 140:
            cursor_x = 55
            cursor_y += 140
    return cursor_y + 155


def _layout_cursive_word(glyphs: dict[str, Any], word: str, start_x: float, scale: float) -> tuple[list[Any], float]:
    """Pieces to draw for one word: (kind, data) and the right edge."""
    characters = [character for character in word if character in glyphs]
    pieces: list[Any] = []
    cursor_x = start_x
    previous: tuple[str, float, float] | None = None  # character, exit x, exit y (font units)
    for index, character in enumerate(characters):
        following = characters[index + 1] if index + 1 < len(characters) else None
        join_next = following is not None and _connects(character, following)
        join_previous = previous is not None and _connects(previous[0], character)
        variant = _cursive_form(glyphs.get(character), join_previous, join_next)
        if variant is None:
            glyph = glyphs[character]
            ink_left, ink_right = _print_ink(glyph)
            pieces.append(("print", cursor_x - ink_left * scale, _print_variant(glyph)["strokes"]))
            cursor_x += (ink_right - ink_left + PRINT_LETTER_GAP_UNITS) * scale
            previous = None
            continue
        written = _written_form(variant)
        all_xs = [point["x"] for stroke in written["strokes"] for point in stroke["points"]] or [0.0]
        entry = written["entry"]
        if join_previous and previous is not None and entry is not None:
            gap = (JOIN_GAP_EM * UNITS_PER_EM + JOIN_SLOPE_RATIO * abs(previous[2] - entry["y"])) * scale
            origin = previous[1] + gap - entry["x"] * scale
            pieces.append(("connector", previous[1], previous[2], origin + entry["x"] * scale, entry["y"]))
        else:
            origin = cursor_x - min(all_xs) * scale
        pieces.append(("cursive", origin, written["strokes"]))
        exit_point = written["exit"]
        previous = None if exit_point is None else (character, origin + exit_point["x"] * scale, exit_point["y"])
        cursor_x = origin + max(all_xs) * scale + 4
    return pieces, cursor_x


def _draw_cursive_line(draw: Any, glyphs: dict[str, Any], line: str, cursor_y: float, scale: float, width: int) -> float:
    """The line as the compiler writes «пропись»: joined letters in the form
    for their place in the word, connections short; other characters in print."""
    cursor_x = 55.0
    colour = (20, 45, 110)
    for word in line.split():
        pieces, right = _layout_cursive_word(glyphs, word, cursor_x, scale)
        if cursor_x > 55 and right > width - 55:
            cursor_x = 55.0
            cursor_y += 140
            pieces, right = _layout_cursive_word(glyphs, word, cursor_x, scale)
        for piece in pieces:
            if piece[0] == "connector":
                _, x0, y0_units, x1, y1_units = piece
                y0 = cursor_y + y0_units * scale
                y1 = cursor_y + y1_units * scale
                handle = max(abs(x1 - x0), 4) / 2
                curve = [
                    (
                        (1 - t) ** 3 * x0 + 3 * (1 - t) ** 2 * t * (x0 + handle) + 3 * (1 - t) * t**2 * (x1 - handle) + t**3 * x1,
                        (1 - t) ** 3 * y0 + 3 * (1 - t) ** 2 * t * y0 + 3 * (1 - t) * t**2 * y1 + t**3 * y1,
                    )
                    for t in (step / 8 for step in range(9))
                ]
                draw.line(curve, fill=colour, width=3, joint="curve")
                continue
            _, origin, strokes = piece
            for stroke in strokes:
                points = [(origin + point["x"] * scale, cursor_y + point["y"] * scale) for point in stroke["points"]]
                if len(points) >= 2:
                    draw.line(points, fill=colour, width=3, joint="curve")
        cursor_x = right + 55
    return cursor_y + 155


def _preview(asset: dict[str, Any], output: Path, pil: Any) -> None:
    Image, ImageDraw = pil
    glyphs = {glyph["unicodeSequence"]: glyph for glyph in asset["glyphs"]}
    has_cursive = all(
        _cursive_variant(glyphs.get(character)) is not None
        for sentence in CONTROL_SENTENCES
        for character in sentence
        if character.isalpha() and not character.isascii()
    )
    # Drawn on a tall canvas and cropped to the content (at least 1000 px).
    width, height = 1800, 2600
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    cursor_y = 70.0
    scale = 0.12
    # «Пропись» first: that is how the orders with joined writing will look.
    if has_cursive:
        for sentence in CONTROL_SENTENCES:
            cursor_y = _draw_cursive_line(draw, glyphs, sentence, cursor_y, scale, width)
        cursor_y += 40
    lines = CONTROL_SENTENCES + (
        "АБВГДЕЁ абвгдеёж Ңң Өө Үү 0123456789",
        ". , ! ? : ; — № + − = × ÷ % √ ≤ ≥ @ # & / \\ * _ { } | ~ ^ $",
    )
    for line in lines:
        cursor_y = _draw_print_line(draw, glyphs, line, cursor_y, scale, width)
    used_height = max(1000, min(height, int(cursor_y) + 20))
    image = image.crop((0, 0, width, used_height))
    output.parent.mkdir(parents=True, exist_ok=True)
    image.save(output, "PNG", optimize=True)


def _print_variant(glyph: dict[str, Any]) -> dict[str, Any]:
    return next((variant for variant in glyph["variants"] if "cursive" not in variant), glyph["variants"][0])


def _cursive_variant(glyph: dict[str, Any] | None) -> dict[str, Any] | None:
    if glyph is None:
        return None
    return next((variant for variant in glyph["variants"] if "cursive" in variant), None)


PRECHECK_EMPTY_CELL_LIMIT = 0.10


def _render_gray(document: Any, page_number: int, cv2: Any, np: Any) -> Any:
    bitmap = document[page_number - 1].render(scale=RENDER_DPI / 72.0, grayscale=True)
    gray = np.asarray(bitmap.to_numpy())
    if gray.ndim == 3:
        gray = cv2.cvtColor(gray, cv2.COLOR_BGR2GRAY)
    return gray


def _detect_template_version(document: Any, qr_detector: Any, cv2: Any, np: Any) -> str:
    """Version from the first readable page QR `HWSFF|version|…`; the page
    count is only a fallback for an unreadable photo."""
    for page_number in range(1, min(len(document), 3) + 1):
        parts = _decode_template_qr(_render_gray(document, page_number, cv2, np), qr_detector, cv2).split("|")
        if len(parts) == 5 and parts[0] == "HWSFF" and parts[1] in TEMPLATE_VERSIONS:
            return parts[1]
    return version_for_page_count(len(document)) or TEMPLATE_VERSION


def _template_qr_problem(decoded: str, version: str, reference: str, page_number: int, total: int) -> str | None:
    """Why a page QR does not match `HWSFF|version|reference|page|total`:
    unreadable, the template of another handwriting, or a page out of place."""
    if decoded == f"HWSFF|{version}|{reference}|{page_number}|{total}":
        return None
    parts = decoded.split("|")
    if len(parts) != 5 or parts[0] != "HWSFF":
        return "TEMPLATE_QR_UNREADABLE"
    if parts[2] != reference:
        return "TEMPLATE_REFERENCE_MISMATCH"
    if parts[1] != version or parts[4] != str(total):
        return "TEMPLATE_VERSION_MISMATCH"
    return "TEMPLATE_PAGE_ORDER"


def _control_text_problems(control_page: Any, version: str, page_number: int, cv2: Any, np: Any) -> list[dict[str, Any]]:
    pixels_per_mm_x = control_page.shape[1] / PAGE_WIDTH_MM
    pixels_per_mm_y = control_page.shape[0] / PAGE_HEIGHT_MM
    problems: list[dict[str, Any]] = []
    for top in control_tops_mm(version)[: len(CONTROL_SENTENCES)]:
        box_top = top + CONTROL_BOX_TOP_OFFSET_MM
        crop = control_page[
            int((box_top + 1) * pixels_per_mm_y) : int((box_top + CONTROL_BOX_HEIGHT_MM - 2) * pixels_per_mm_y),
            int(20 * pixels_per_mm_x) : int(190 * pixels_per_mm_x),
        ]
        normalized = cv2.divide(crop, cv2.GaussianBlur(crop, (0, 0), 21), scale=255)
        _, ink = cv2.threshold(normalized, 105, 255, cv2.THRESH_BINARY_INV)
        if int(np.count_nonzero(ink)) < crop.size * 0.002:
            problems.append({"page": page_number, "character": None, "code": "CONTROL_TEXT_EMPTY"})
    return problems


# Words written by the pen (the control sentences, the word page): how wide
# a word comes out and how far apart words stand in the client's own
# writing. The compiler fits the room of its joins and spaces to them.
WORD_RESAMPLE_MM = 0.15
# Points of a line (arc-length resampled) in the busiest rows: the band of
# the lowercase letters. A row with this share of the busiest one is in it.
CORE_ROW_SHARE = 0.35
CORE_BINS = 60
# A gap wider than this share of the core height parts two words.
WORD_SPLIT_CORE = 0.55
# A group of strokes narrower than this share of the widest line is not a line of its own.
NARROW_LINE_SHARE = 0.25
MAX_WORD_SAMPLES = 120


def _resample(points: Any, step: float, np: Any) -> Any:
    """Points every `step` along a polyline: density by length, not by time."""
    if len(points) < 2:
        return points
    segments = np.hypot(*np.diff(points, axis=0).T)
    along = np.concatenate([[0.0], np.cumsum(segments)])
    if along[-1] <= 0:
        return points[:1]
    stations = np.arange(0.0, along[-1] + 1e-9, step)
    return np.column_stack([np.interp(stations, along, points[:, 0]), np.interp(stations, along, points[:, 1])])


def _core_height(points: Any, np: Any) -> float:
    """Height of the busiest band of a line's ink (the lowercase body)."""
    histogram, edges = np.histogram(points[:, 1], bins=CORE_BINS)
    rows = edges[:-1][histogram >= histogram.max() * CORE_ROW_SHARE]
    return float(rows.max() - rows.min() + (edges[1] - edges[0])) if rows.size else 0.0


# The body of the letters, measured where they stand: in windows about one
# letter wide, the height between these percentiles of the ink (the feet
# and shoulders of the letters, not the loops and tails). Unlike the core
# of a whole line it does not grow when the line drifts or its letters hop.
BODY_LOW_PERCENTILE = 20.0
BODY_HIGH_PERCENTILE = 80.0
BODY_WINDOW_MIN_POINTS = 15


def _body_height(points: Any, window: float, np: Any) -> float:
    """Median height of the letters' bodies along a line, in windows `window` wide."""
    heights = []
    for left in np.arange(float(points[:, 0].min()), float(points[:, 0].max()), window):
        inside = points[(points[:, 0] >= left) & (points[:, 0] < left + window)]
        if len(inside) >= BODY_WINDOW_MIN_POINTS:
            low, high = np.percentile(inside[:, 1], [BODY_LOW_PERCENTILE, BODY_HIGH_PERCENTILE])
            heights.append(float(high - low))
    return float(np.median(heights)) if heights else 0.0


def _written_lines(strokes: list[Any], np: Any) -> list[list[Any]]:
    """Pen strokes of a box grouped into written lines, top to bottom."""
    lines: list[list[Any]] = []
    heights = [float(np.ptp(stroke[:, 1])) for stroke in strokes]
    tolerance = max(1.0, float(np.median(heights)) * 0.8) if heights else 1.0
    for stroke in sorted(strokes, key=lambda item: float(item[:, 1].mean())):
        centre = float(stroke[:, 1].mean())
        for line in lines:
            if abs(float(np.median([item[:, 1].mean() for item in line])) - centre) < tolerance:
                line.append(stroke)
                break
        else:
            lines.append([stroke])
    # the top of a tall capital («Б», «Д») or a mark stands above its line:
    # a «line» far narrower than the written ones belongs to the nearest one
    def span(line: list[Any]) -> float:
        return max(float(item[:, 0].max()) for item in line) - min(float(item[:, 0].min()) for item in line)

    def centre(line: list[Any]) -> float:
        return float(np.median([item[:, 1].mean() for item in line]))

    while len(lines) > 1:
        widest = max(span(line) for line in lines)
        narrow = [line for line in lines if span(line) < widest * NARROW_LINE_SHARE]
        if not narrow:
            break
        stray = min(narrow, key=span)
        # by identity: `list.remove` compares the stroke arrays and fails
        lines = [line for line in lines if line is not stray]
        # into a written line, not into another stray mark
        written = [line for line in lines if span(line) >= widest * NARROW_LINE_SHARE] or lines
        min(written, key=lambda line: abs(centre(line) - centre(stray))).extend(stray)
    return [sorted(line, key=lambda item: float(item[:, 0].min())) for line in sorted(lines, key=centre)]


def _word_samples(
    strokes_mm: list[Any], texts: list[str], glyph_core_units: float, np: Any
) -> list[dict[str, Any]]:
    """Pen words of one box paired with their text, in font em units.

    `glyph_core_units` is the body height of the hand's own lowercase
    letters in font units: the same measure taken on the words gives the
    scale from the box (mm) to the font, whatever size the client wrote the
    words in.
    Nothing is returned when the words cannot be paired with the text.
    """
    measured: list[tuple[float, float | None, float]] = []
    for line in _written_lines(strokes_mm, np):
        resampled = np.vstack([_resample(stroke, WORD_RESAMPLE_MM, np) for stroke in line])
        core = _core_height(resampled, np)
        if core <= 0:
            return []
        spans = sorted((float(stroke[:, 0].min()), float(stroke[:, 0].max())) for stroke in line)
        words = [list(spans[0])]
        for left, right in spans[1:]:
            if left - words[-1][1] > WORD_SPLIT_CORE * core:
                words.append([left, right])
            else:
                words[-1][1] = max(words[-1][1], right)
        body = _body_height(resampled, core, np)
        if body <= 0:
            return []
        for index, (left, right) in enumerate(words):
            gap = words[index + 1][0] - right if index + 1 < len(words) else None
            measured.append((right - left, gap, body))
    if len(measured) != len(texts):
        return []
    samples = []
    for text, (width, gap, body) in zip(texts, measured):
        scale = glyph_core_units / body / UNITS_PER_EM
        sample: dict[str, Any] = {"text": text, "widthEm": round(width * scale, 4)}
        if gap is not None:
            sample["gapAfterEm"] = round(gap * scale, 4)
        samples.append(sample)
    return samples


def _glyph_core_units(glyphs: list[dict[str, Any]], cursive: bool, np: Any) -> float:
    """Body height (font units) of the hand's lowercase letters, as `_body_height` measures a line: the median over the letters."""
    letters = CURSIVE_X_HEIGHT_LETTERS if cursive else PRINT_X_HEIGHT_LETTERS + CURSIVE_X_HEIGHT_LETTERS
    heights = []
    for glyph in glyphs:
        if glyph["unicodeSequence"] not in letters:
            continue
        variants = [variant for variant in glyph["variants"] if ("cursive" in variant) == cursive]
        for variant in variants[:1]:
            lines = [np.array([(point["x"], point["y"]) for point in stroke["points"]], dtype=float) for stroke in variant["strokes"]]
            points = np.vstack([_resample(line, WORD_RESAMPLE_MM * UNITS_PER_EM / 25.0, np) for line in lines if len(line)])
            low, high = np.percentile(points[:, 1], [BODY_LOW_PERCENTILE, BODY_HIGH_PERCENTILE])
            heights.append(float(high - low))
    return float(np.median(heights)) if heights else 0.0

def _box_words(
    ink: PageInk, aligned: Any, boxes: Iterable[tuple[str, float, float]], core_units: float, np: Any
) -> list[dict[str, Any]]:
    """Word samples of the boxes `(text, top mm, height mm)` of one page."""
    samples: list[dict[str, Any]] = []
    for text, box_top, height in boxes:
        strokes = _box_strokes(ink, aligned, box_top, height)
        if strokes:
            samples.extend(_word_samples(strokes, text.split(), core_units, np))
    return samples


def _box_strokes(ink: PageInk, aligned: Any, box_top: float, height: float) -> list[Any]:
    """Pen strokes (mm) written in a box across the page."""
    pixels_per_mm_x = aligned.shape[1] / PAGE_WIDTH_MM
    pixels_per_mm_y = aligned.shape[0] / PAGE_HEIGHT_MM
    return [
        stroke / (pixels_per_mm_x, pixels_per_mm_y)
        for stroke in ink.in_rect(0, box_top * pixels_per_mm_y, aligned.shape[1], (box_top + height) * pixels_per_mm_y)
        if len(stroke) > 1
    ]


def _words_page_strokes(ink: PageInk | None, aligned: Any | None) -> list[Any]:
    """Pen strokes (mm) of the word boxes of the words page."""
    if ink is None or aligned is None:
        return []
    return [
        stroke
        for top in word_row_tops_mm()
        for stroke in _box_strokes(ink, aligned, top + WORD_BOX_TOP_OFFSET_MM, WORD_BOX_HEIGHT_MM)
    ]


def _hand_words(
    ink: PageInk | None,
    aligned: Any,
    version: str,
    glyphs: list[dict[str, Any]],
    cursive: bool,
    np: Any,
    words_ink: PageInk | None = None,
    words_aligned: Any | None = None,
) -> list[dict[str, Any]]:
    """Word samples written by the pen: the control sentences and, in
    HW-SFF-7.1, the page of words."""
    core_units = _glyph_core_units(glyphs, cursive, np)
    if core_units <= 0:
        return []
    samples: list[dict[str, Any]] = []
    if ink is not None:
        boxes = [
            (sentence, top + CONTROL_BOX_TOP_OFFSET_MM, CONTROL_BOX_HEIGHT_MM)
            for sentence, top in zip(CONTROL_SENTENCES, control_tops_mm(version))
        ]
        samples.extend(_box_words(ink, aligned, boxes, core_units, np))
    if words_ink is not None and words_aligned is not None:
        # the printed words over a box are not ink: only the box is read
        boxes = [(words, top + WORD_BOX_TOP_OFFSET_MM, WORD_BOX_HEIGHT_MM) for words, top in zip(WORD_LINES, word_row_tops_mm())]
        samples.extend(_box_words(words_ink, words_aligned, boxes, core_units, np))
    return samples[:MAX_WORD_SAMPLES]


def precheck_pdf(input_pdf: Path, reference: str, output_report: Path, check_empty_cells: bool = True) -> dict[str, Any]:
    """Fast pre-payment check: QR reference, page markers, page count/order.

    Never extracts glyphs, never vectorizes and never writes an SFF asset.
    """
    cv2, pdfium, np, _, _, _ = _dependencies()
    if not input_pdf.is_file() or input_pdf.stat().st_size <= 0 or input_pdf.stat().st_size > MAX_INPUT_BYTES:
        raise ProcessingError("INVALID_PDF_SIZE", "PDF size is outside the allowed range")
    try:
        document = pdfium.PdfDocument(str(input_pdf))
    except Exception as error:
        raise ProcessingError("INVALID_PDF", "PDF cannot be opened") from error
    page_count = len(document)
    qr_detector = cv2.QRCodeDetector()
    template_version = (
        _detect_template_version(document, qr_detector, cv2, np) if 0 < page_count <= MAX_PAGES else TEMPLATE_VERSION
    )
    specifications = pages(template_version)
    expected_pages = template_page_count(template_version)
    problems: list[dict[str, Any]] = []
    total_cells = 0
    empty_cells = 0
    if page_count != expected_pages:
        problems.append({"page": None, "character": None, "code": "PAGE_COUNT_MISMATCH"})
    else:
        for page_number in range(1, expected_pages + 1):
            gray = _render_gray(document, page_number, cv2, np)
            qr_problem = _template_qr_problem(
                _decode_template_qr(gray, qr_detector, cv2), template_version, reference, page_number, expected_pages
            )
            if qr_problem is not None:
                problems.append({"page": page_number, "character": None, "code": qr_problem})
                continue
            try:
                aligned = _align_page(gray, cv2, np)
            except ProcessingError as error:
                problems.append({"page": page_number, "character": None, "code": error.code})
                continue
            if 2 <= page_number <= len(specifications) + 1:
                specification = specifications[page_number - 2]
                for cell in specification.cells:
                    if is_cursive_cell(specification, cell) and not cursive_required(template_version):
                        continue  # «пропись» cells are optional there
                    crop = _cell_crop(aligned, cell)
                    if crop is None:
                        problems.append({"page": page_number, "character": cell.character, "code": "CELL_OUTSIDE_PAGE"})
                        continue
                    total_cells += 1
                    if check_empty_cells and int(np.count_nonzero(_cell_ink(crop, cv2))) < crop.size * 0.003:
                        empty_cells += 1
    document.close()
    if check_empty_cells and total_cells > 0 and empty_cells / total_cells > PRECHECK_EMPTY_CELL_LIMIT:
        problems.append({"page": None, "character": None, "code": "TOO_MANY_EMPTY_CELLS"})
    report = {
        "schemaVersion": 1,
        "templateVersion": template_version,
        "reference": reference,
        "pageCount": page_count,
        "expectedPageCount": expected_pages,
        "checkedCellCount": total_cells,
        "emptyCellCount": empty_cells,
        "problems": problems,
    }
    output_report.parent.mkdir(parents=True, exist_ok=True)
    output_report.write_text(json.dumps(report, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return {"status": "NEEDS_CORRECTION" if problems else "OK", **report}


def process_pdf(input_pdf: Path, reference: str, output_sff: Path, output_preview: Path, output_report: Path) -> dict[str, Any]:
    cv2, pdfium, np, pil, _, skeletonize = _dependencies()
    if not input_pdf.is_file() or input_pdf.stat().st_size <= 0 or input_pdf.stat().st_size > MAX_INPUT_BYTES:
        raise ProcessingError("INVALID_PDF_SIZE", "PDF size is outside the allowed range")
    try:
        document = pdfium.PdfDocument(str(input_pdf))
    except Exception as error:
        raise ProcessingError("INVALID_PDF", "PDF cannot be opened") from error
    page_count = len(document)
    qr_detector = cv2.QRCodeDetector()
    template_version = (
        _detect_template_version(document, qr_detector, cv2, np) if 0 < page_count <= MAX_PAGES else TEMPLATE_VERSION
    )
    specifications = pages(template_version)
    expected_pages = template_page_count(template_version)
    if page_count != expected_pages or page_count > MAX_PAGES:
        raise ProcessingError("PAGE_COUNT_MISMATCH", f"Expected {expected_pages} pages", {"expected": expected_pages, "actual": page_count})
    glyphs: list[dict[str, Any]] = []
    problems: list[dict[str, Any]] = []

    def aligned_page(page_number: int) -> Any | None:
        gray = _render_gray(document, page_number, cv2, np)
        qr_problem = _template_qr_problem(
            _decode_template_qr(gray, qr_detector, cv2), template_version, reference, page_number, expected_pages
        )
        if qr_problem is not None:
            problems.append({"page": page_number, "character": None, "code": qr_problem})
            return None
        try:
            transform, size = _align_transform(gray, cv2, np)
        except ProcessingError as error:
            problems.append({"page": page_number, "character": None, "code": error.code})
            return None
        page_ink[page_number] = _page_ink(document, page_number, transform, cv2, np)
        return cv2.warpPerspective(gray, transform, size, borderValue=255)

    page_ink: dict[int, PageInk | None] = {}
    cursive_forms: list[dict[str, Any]] = []
    cursive_problems: list[dict[str, Any]] = []
    cursive_cells = 0
    cursive_empty = 0
    control_number = control_page_number(template_version)
    first_page = aligned_page(1)
    for page_index, specification in enumerate(specifications, start=1):
        aligned = aligned_page(page_index + 1)
        if aligned is None:
            continue
        for cell in specification.cells:
            if is_cursive_cell(specification, cell):
                cursive_cells += 1
                form, problem = _extract_cursive(aligned, cell, cv2, np, skeletonize, page_ink.get(page_index + 1))
                if form is None:
                    cursive_empty += problem == "EMPTY_CELL"
                    cursive_problems.append({"page": page_index + 1, "character": cell.character, "code": problem})
                else:
                    cursive_forms.append(form)
                continue
            glyph, problem = _extract_glyph(aligned, cell, cv2, np, skeletonize, page_ink.get(page_index + 1))
            if glyph is None:
                problems.append({"page": page_index + 1, "character": cell.character, "code": problem})
            else:
                glyphs.append(glyph)
    control_page = first_page if control_number == 1 else aligned_page(control_number)
    # HW-SFF-7.1: the words are optional, an empty page is no problem
    words_page = words_page_number(template_version)
    words_aligned = aligned_page(words_page) if words_page is not None else None
    if control_page is not None:
        problems.extend(_control_text_problems(control_page, template_version, control_number, cv2, np))
    # «Пропись» is all-or-nothing: untouched pages mean print only; once the
    # client started them, every letter must be readable.
    # A «пропись» blank (HW-SFF-7.0-C) has no print Cyrillic: its letters
    # are required.
    cursive_requested = cursive_cells > 0 and (cursive_required(template_version) or cursive_empty < cursive_cells)
    if cursive_requested:
        problems.extend(cursive_problems)
    present = {glyph["unicodeSequence"] for glyph in glyphs}
    missing = [character for character in all_characters(template_version) if character not in present]
    report = {
        "schemaVersion": 1,
        "templateVersion": template_version,
        "cursiveRequested": cursive_requested,
        "cursiveGlyphCount": len(cursive_forms) if cursive_requested else 0,
        "requiredCursiveGlyphCount": cursive_cell_count(template_version) if cursive_requested else 0,
        "reference": reference,
        "pageCount": page_count,
        "glyphCount": len(glyphs),
        "requiredGlyphCount": len(all_characters(template_version)),
        "missingGlyphs": missing,
        "problems": problems,
    }
    output_report.parent.mkdir(parents=True, exist_ok=True)
    output_report.write_text(json.dumps(report, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if problems or missing:
        return {"status": "NEEDS_CORRECTION", **report}
    if cursive_requested:
        _level_cursive(cursive_forms)
        _lean_cursive(cursive_forms, _words_page_strokes(page_ink.get(words_page) if words_page is not None else None, words_aligned), np)
        if words_page is not None and page_ink.get(words_page) is not None and words_aligned is not None:
            rows = [
                _box_strokes(page_ink[words_page], words_aligned, top + WORD_BOX_TOP_OFFSET_MM, WORD_BOX_HEIGHT_MM)
                for top in word_row_tops_mm()
            ]
            cursive_forms.extend(_word_letter_forms(cursive_forms, rows, _cursive_core_units(cursive_forms, np), np))
        if template_version in SEVEN_VERSIONS:
            _match_print_to_cursive(glyphs, cursive_forms)
        _attach_cursive(glyphs, cursive_forms)
    asset = {
        "schemaVersion": 1,
        "unitsPerEm": UNITS_PER_EM,
        "ascent": 850,
        "descent": 150,
        "defaultAdvance": 650,
        "glyphs": glyphs,
    }
    cell_pages = [page_index + 1 for page_index, specification in enumerate(specifications, start=1) if specification.cells]
    if cell_pages and all(page_ink.get(page) is not None for page in cell_pages):
        # every letter is the path of the pen, in writing order
        hand: dict[str, Any] = {"source": "pen"}
        if control_page is not None:
            words = _hand_words(
                page_ink.get(control_number),
                control_page,
                template_version,
                glyphs,
                cursive_requested,
                np,
                page_ink.get(words_page) if words_page is not None else None,
                words_aligned,
            )
            if words:
                hand["words"] = words
        asset["hand"] = hand
    output_sff.parent.mkdir(parents=True, exist_ok=True)
    output_sff.write_text(json.dumps(asset, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    _preview(asset, output_preview, pil)
    return {"status": "WAITING_FOR_USER_APPROVAL", **report, "sffPath": str(output_sff), "previewPath": str(output_preview)}


def main() -> int:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("health")
    template = subparsers.add_parser("generate-template")
    template.add_argument("--reference", required=True)
    template.add_argument("--output", type=Path, required=True)
    template.add_argument("--style", choices=sorted(STYLE_VERSIONS), default="print")
    precheck = subparsers.add_parser("precheck")
    precheck.add_argument("--input", type=Path, required=True)
    precheck.add_argument("--reference", required=True)
    precheck.add_argument("--output-report", type=Path, required=True)
    precheck.add_argument("--skip-empty-cells-check", action="store_true")
    process = subparsers.add_parser("process")
    process.add_argument("--input", type=Path, required=True)
    process.add_argument("--reference", required=True)
    process.add_argument("--output-sff", type=Path, required=True)
    process.add_argument("--output-preview", type=Path, required=True)
    process.add_argument("--output-report", type=Path, required=True)
    arguments = parser.parse_args()
    try:
        if arguments.command == "health":
            _dependencies()
            _font_path()
            result = {
                "status": "OK",
                "templateVersion": TEMPLATE_VERSION,
                "characterCount": len(all_characters()),
                "cursiveCharacterCount": len(all_cursive_characters()),
            }
        elif arguments.command == "generate-template":
            result = generate_template(arguments.reference, arguments.output, STYLE_VERSIONS[arguments.style])
        elif arguments.command == "precheck":
            result = precheck_pdf(arguments.input, arguments.reference, arguments.output_report, not arguments.skip_empty_cells_check)
        else:
            result = process_pdf(arguments.input, arguments.reference, arguments.output_sff, arguments.output_preview, arguments.output_report)
        print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
        return 0
    except ProcessingError as error:
        print(json.dumps({"status": "FAILED", "errorCode": error.code, "message": str(error), "details": error.details}, ensure_ascii=True, separators=(",", ":")))
        return 2
    except Exception as error:
        print(json.dumps({"status": "FAILED", "errorCode": "UNEXPECTED_PROCESSING_ERROR", "message": type(error).__name__}, separators=(",", ":")))
        return 3


if __name__ == "__main__":
    raise SystemExit(main())

