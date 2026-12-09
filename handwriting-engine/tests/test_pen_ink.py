"""Blanks filled in on a tablet: the pen strokes are read, not traced."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

try:
    import cv2
    import numpy as np
    import pypdfium2 as pdfium
    import pypdfium2.raw as pdfium_raw
    from skimage.morphology import skeletonize

    from template_spec import (
        PAGE_HEIGHT_MM,
        PAGE_WIDTH_MM,
        WORD_BOX_TOP_OFFSET_MM,
        WORD_BOX_HEIGHT_MM,
        WORD_LINES,
        Cell,
        word_row_tops_mm,
    )
    from worker import (
        RENDER_DPI,
        UNITS_PER_EM,
        PageInk,
        _box_words,
        LEVEL_MAX_SHIFT_UNITS,
        LEVEL_PERCENTILE,
        WORD_RESAMPLE_MM,
        _body_height,
        _core_height,
        _extract_glyph,
        _ink_percentile,
        _level_cursive,
        _page_ink,
        _resample,
        _word_samples,
        _written_lines,
    )

    DEPENDENCIES_AVAILABLE = True
except ImportError:
    DEPENDENCIES_AVAILABLE = False

CELL = (13.0, 42.0, 34.0, 33.0)


def px(x_mm: float, y_mm: float) -> tuple[float, float]:
    scale = RENDER_DPI / 25.4
    return x_mm * scale, y_mm * scale


@unittest.skipUnless(DEPENDENCIES_AVAILABLE, "handwriting engine dependencies are not installed")
class PenInkTest(unittest.TestCase):
    def blank(self):
        width = int(PAGE_WIDTH_MM / 25.4 * RENDER_DPI)
        height = int(PAGE_HEIGHT_MM / 25.4 * RENDER_DPI)
        return np.full((height, width), 255, dtype=np.uint8)

    def test_a_letter_is_the_pen_stroke_in_writing_order_and_direction(self) -> None:
        x, y = CELL[0], CELL[1]
        # «л»-like stroke written from the bottom left, up and down again
        path = [px(x + 8, y + 24), px(x + 14, y + 12), px(x + 20, y + 12), px(x + 24, y + 24)]
        dense = []
        for (x1, y1), (x2, y2) in zip(path, path[1:]):
            for share in np.linspace(0, 1, 30, endpoint=False):
                dense.append((x1 + (x2 - x1) * share, y1 + (y2 - y1) * share))
        dense.append(path[-1])
        page = self.blank()
        cv2.polylines(page, [np.int32(dense)], False, 0, 5)

        glyph, problem = _extract_glyph(
            page, Cell("л", *CELL, 24.0), cv2, np, skeletonize, PageInk([np.float64(dense)])
        )

        self.assertIsNone(problem)
        assert glyph is not None
        strokes = glyph["variants"][0]["strokes"]
        self.assertEqual(len(strokes), 1)  # one movement, never broken up
        first, last = strokes[0]["points"][0], strokes[0]["points"][-1]
        self.assertLess(first["x"], last["x"])  # starts where the pen landed
        self.assertGreater(first["y"], strokes[0]["points"][1]["y"] - 1)

    def test_ink_annotations_of_a_pdf_page_are_read_in_order(self) -> None:
        document = pdfium.PdfDocument.new()
        page = document.new_page(595.0, 842.0)
        for stroke in ([(100, 700), (120, 720), (140, 700)], [(200, 700), (210, 690)]):
            annotation = pdfium_raw.FPDFPage_CreateAnnot(page, 15)
            points = (pdfium_raw.FS_POINTF * len(stroke))(*[pdfium_raw.FS_POINTF(x, y) for x, y in stroke])
            pdfium_raw.FPDFAnnot_AddInkStroke(annotation, points, len(stroke))
            pdfium_raw.FPDFPage_CloseAnnot(annotation)
        identity = np.eye(3, dtype=np.float64)

        ink = _page_ink(document, 1, identity, cv2, np)

        assert ink is not None
        self.assertEqual(len(ink.strokes), 2)
        scale = RENDER_DPI / 72.0
        first = ink.strokes[0]
        self.assertAlmostEqual(first[0][0], 100 * scale, places=3)
        self.assertAlmostEqual(first[0][1], (842 - 700) * scale, places=3)
        self.assertLess(first[1][1], first[0][1])  # PDF y up → page y down

    def test_a_page_without_ink_has_no_pen_strokes(self) -> None:
        document = pdfium.PdfDocument.new()
        document.new_page(595.0, 842.0)
        self.assertIsNone(_page_ink(document, 1, np.eye(3), cv2, np))

    def test_written_words_are_measured_against_the_hand_letters(self) -> None:
        # two words on one line, core 5 mm high, 30 and 20 mm wide, 6 mm apart
        def word(left: float, width: float) -> list:
            xs = np.linspace(left, left + width, 80)
            return [np.column_stack([xs, 50 + 2.5 * np.sin(xs * 3) + 2.5])]

        strokes = word(10, 30) + word(46, 20)

        samples = _word_samples(strokes, ["первое", "слово"], 500.0, np)

        self.assertEqual([sample["text"] for sample in samples], ["первое", "слово"])
        ratio = samples[0]["widthEm"] / samples[1]["widthEm"]
        self.assertAlmostEqual(ratio, 1.5, places=1)
        self.assertIn("gapAfterEm", samples[0])
        self.assertNotIn("gapAfterEm", samples[1])
        self.assertGreater(samples[0]["gapAfterEm"], 0)
        # the body of the line's letters ↔ 500 font units
        ink = np.vstack([_resample(stroke, WORD_RESAMPLE_MM, np) for stroke in strokes])
        body = _body_height(ink, _core_height(ink, np), np)
        self.assertGreater(body, 0)
        self.assertAlmostEqual(samples[0]["widthEm"] * UNITS_PER_EM / 500 * body, 30, delta=0.5)

    def test_a_drifting_line_is_measured_by_its_letters(self) -> None:
        # the same two words, once level and once climbing 4 mm along the line:
        # the drift is not part of the letters' size
        def line(slope: float) -> list:
            strokes = []
            for left, width in ((10, 30), (46, 20)):
                xs = np.linspace(left, left + width, 80)
                strokes.append(np.column_stack([xs, 50 + 2.5 * np.sin(xs * 3) + 2.5 - slope * xs]))
            return strokes

        level = _word_samples(line(0.0), ["первое", "слово"], 500.0, np)
        drifting = _word_samples(line(4.0 / 56.0), ["первое", "слово"], 500.0, np)

        self.assertAlmostEqual(drifting[0]["widthEm"] / level[0]["widthEm"], 1.0, delta=0.05)
        self.assertAlmostEqual(drifting[0]["gapAfterEm"] / level[0]["gapAfterEm"], 1.0, delta=0.05)

    def test_joined_letters_are_lined_up(self) -> None:
        def form(character: str, top: float, bottom: float, **anchors) -> dict:
            ys = np.linspace(top, bottom, 40)
            points = [{"x": float(100 + 50 * np.sin(y)), "y": float(y)} for y in ys]
            return {"unicodeSequence": character, "strokes": [{"points": points}], "cursive": dict(anchors)}

        forms = [
            form("а", 570, 714),
            form("е", 540, 684, entry={"x": 0.0, "y": 680.0}, exit={"x": 200.0, "y": 684.0}),
            form("и", 600, 744),
            form("м", 570, 714),
            form("у", 600, 860),
            form("ф", 400, 900),
            form("Б", 300, 760),
        ]

        _level_cursive(forms)

        def foot(index: int) -> float:
            return _ink_percentile(forms[index]["strokes"], 100 - LEVEL_PERCENTILE)

        def shoulder(index: int) -> float:
            return _ink_percentile(forms[index]["strokes"], LEVEL_PERCENTILE)

        # «е» and «и» stand on the line of «а», «м»; «у» hangs from their x-height
        for index in (1, 2):
            self.assertAlmostEqual(foot(index), foot(0), delta=1)
        self.assertAlmostEqual(shoulder(4), shoulder(0), delta=1)
        # the joins move with the letter
        self.assertAlmostEqual(forms[1]["cursive"]["entry"]["y"], 710, delta=1)
        self.assertAlmostEqual(forms[1]["cursive"]["exit"]["y"], 714, delta=1)
        # «ф» and capitals keep their place
        self.assertEqual(min(point["y"] for point in forms[5]["strokes"][0]["points"]), 400)
        self.assertEqual(min(point["y"] for point in forms[6]["strokes"][0]["points"]), 300)

    def test_a_letter_far_off_the_line_is_left_as_it_is(self) -> None:
        def form(character: str, top: float) -> dict:
            points = [{"x": 100.0, "y": float(y)} for y in np.linspace(top, top + 144, 20)]
            return {"unicodeSequence": character, "strokes": [{"points": points}], "cursive": {}}

        forms = [form("а", 570), form("м", 570), form("о", 570), form("е", 570 + LEVEL_MAX_SHIFT_UNITS + 50)]

        _level_cursive(forms)

        self.assertEqual(forms[3]["strokes"][0]["points"][0]["y"], 570 + LEVEL_MAX_SHIFT_UNITS + 50)

    def test_the_top_of_a_tall_capital_stays_in_its_line(self) -> None:
        # «Б»: its top stroke is written well above the lowercase letters
        def word(left: float, width: float) -> list:
            xs = np.linspace(left, left + width, 80)
            return [np.column_stack([xs, 50 + 2.5 * np.sin(xs * 3) + 2.5])]

        capital_top = np.column_stack([np.linspace(10, 13, 12), np.full(12, 43.0)])
        strokes = [capital_top] + word(10, 30) + word(46, 30) + word(82, 20)

        samples = _word_samples(strokes, ["Бишкек", "Москва", "дом"], 500.0, np)

        self.assertEqual([sample["text"] for sample in samples], ["Бишкек", "Москва", "дом"])

    def test_lines_with_strokes_of_different_lengths_are_grouped(self) -> None:
        # two narrow stray groups of different sizes: merging them must not
        # compare the stroke arrays
        def word(left: float, width: float, y: float) -> list:
            xs = np.linspace(left, left + width, 80)
            return [np.column_stack([xs, y + 2.5 * np.sin(xs * 3) + 2.5])]

        dot = np.column_stack([np.linspace(30, 30.5, 13), np.full(13, 44.0)])
        mark = np.column_stack([np.linspace(60, 61, 27), np.full(27, 36.0)])
        strokes = word(10, 60, 50) + word(10, 60, 70) + [dot, mark]

        lines = _written_lines(strokes, np)

        self.assertEqual(len(lines), 2)
        self.assertEqual(sum(len(line) for line in lines), 4)

    def test_words_that_do_not_match_the_text_give_no_samples(self) -> None:
        xs = np.linspace(10, 40, 50)
        strokes = [np.column_stack([xs, 50 + np.sin(xs)])]
        self.assertEqual(_word_samples(strokes, ["два", "слова"], 500.0, np), [])

    def test_the_words_page_is_read_box_by_box(self) -> None:
        # the first row of the words page: five words written in its box, and
        # a pen slip over the printed words above it that is not a word
        texts = WORD_LINES[0].split()
        top = word_row_tops_mm()[0] + WORD_BOX_TOP_OFFSET_MM
        baseline = top + 14
        strokes = []
        left = 20.0
        for text in texts:
            width = 4.0 * len(text)
            xs = np.linspace(left, left + width, 20 * len(text))
            strokes.append(np.float64([px(x, baseline - 2 - 2 * np.sin(x * 3)) for x in xs]))
            left += width + 6
        slip = np.float64([px(x, top - 4) for x in np.linspace(20, 120, 50)])
        ink = PageInk([slip, *strokes])
        boxes = [(WORD_LINES[0], top, WORD_BOX_HEIGHT_MM)]

        samples = _box_words(ink, self.blank(), boxes, 500.0, np)

        self.assertEqual([sample["text"] for sample in samples], texts)
        widths = [sample["widthEm"] for sample in samples]
        # «бумага» (6 letters) is twice as wide as «дом» (3)
        self.assertAlmostEqual(widths[3] / widths[0], 2.0, delta=0.15)


if __name__ == "__main__":
    unittest.main()
