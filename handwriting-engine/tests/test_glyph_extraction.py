import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# Pure helpers: worker imports its image libraries lazily.
from template_spec import Cell
from worker import _attach_cursive, _cursive_form, _template_qr_problem, _written_form

try:
    import cv2
    import numpy as np
    from skimage.morphology import skeletonize

    from template_spec import PAGE_HEIGHT_MM, PAGE_WIDTH_MM
    from worker import RENDER_DPI, _extract_cursive, _extract_glyph

    DEPENDENCIES_AVAILABLE = True
except ImportError:
    DEPENDENCIES_AVAILABLE = False

CELL = (13.0, 42.0, 34.0, 33.0)


def blank_page():
    width = int(PAGE_WIDTH_MM / 25.4 * RENDER_DPI)
    height = int(PAGE_HEIGHT_MM / 25.4 * RENDER_DPI)
    return np.full((height, width), 255, dtype=np.uint8)


def px(x_mm: float, y_mm: float) -> tuple[int, int]:
    scale = RENDER_DPI / 25.4
    return int(round(x_mm * scale)), int(round(y_mm * scale))


def cell(character: str) -> "Cell":
    x, y, width, height = CELL
    return Cell(character, x, y, width, height, 24.0)


def extract(page, character: str):
    return _extract_glyph(page, cell(character), cv2, np, skeletonize)


@unittest.skipUnless(DEPENDENCIES_AVAILABLE, "handwriting engine dependencies are not installed")
class GlyphExtractionTest(unittest.TestCase):
    def test_tall_capital_reaching_the_label_strip_is_kept_in_the_standard_frame(self) -> None:
        page = blank_page()
        x, y = CELL[0], CELL[1]
        # Starts 4 mm under the cell top: above the standard crop (7 mm).
        cv2.line(page, px(x + 10, y + 4), px(x + 22, y + 27), 0, 5)
        cv2.line(page, px(x + 22, y + 27), px(x + 28, y + 12), 0, 5)

        glyph, problem = extract(page, "Ж")

        self.assertIsNone(problem)
        assert glyph is not None
        self.assertLess(glyph["boundingBox"]["minY"], 0)
        self.assertGreater(glyph["boundingBox"]["maxY"], 800)

    def test_glyph_touching_the_cell_frame_is_still_rejected(self) -> None:
        page = blank_page()
        x, y = CELL[0], CELL[1]
        cv2.line(page, px(x + 10, y + 0.5), px(x + 20, y + 27), 0, 5)

        _, problem = extract(page, "Ж")

        self.assertEqual("GLYPH_TOUCHES_BORDER", problem)

    def test_full_stop_dot_becomes_a_short_stroke(self) -> None:
        page = blank_page()
        x, y = CELL[0], CELL[1]
        cv2.circle(page, px(x + 17, y + 23), 4, 0, -1)

        glyph, problem = extract(page, ".")

        self.assertIsNone(problem)
        assert glyph is not None
        strokes = glyph["variants"][0]["strokes"]
        self.assertGreaterEqual(len(strokes), 1)
        self.assertTrue(all(len(stroke["points"]) >= 2 for stroke in strokes))

    def test_short_dash_is_accepted(self) -> None:
        page = blank_page()
        x, y = CELL[0], CELL[1]
        cv2.line(page, px(x + 13, y + 20), px(x + 19, y + 20), 0, 5)

        _, problem = extract(page, "-")

        self.assertIsNone(problem)

    def test_empty_small_mark_cell_is_still_empty(self) -> None:
        _, problem = extract(blank_page(), ".")

        self.assertEqual("EMPTY_CELL", problem)

    def test_tiny_mark_in_a_letter_cell_is_still_rejected(self) -> None:
        page = blank_page()
        x, y = CELL[0], CELL[1]
        cv2.line(page, px(x + 13, y + 20), px(x + 15, y + 20), 0, 5)

        glyph, problem = extract(page, "А")

        self.assertIsNone(glyph)
        self.assertIn(problem, {"EMPTY_CELL", "GLYPH_TOO_SMALL"})

    def test_thin_vertical_bar_is_accepted(self) -> None:
        page = blank_page()
        x, y = CELL[0], CELL[1]
        # 0.5 mm pen, 15 mm tall: far narrower than the letter width threshold
        cv2.line(page, px(x + 16, y + 9), px(x + 16, y + 24), 0, 6)

        glyph, problem = extract(page, "|")

        self.assertIsNone(problem)
        self.assertIsNotNone(glyph)

    def test_same_thin_stroke_in_a_letter_cell_is_too_small(self) -> None:
        page = blank_page()
        x, y = CELL[0], CELL[1]
        cv2.line(page, px(x + 16, y + 9), px(x + 16, y + 24), 0, 6)

        _, problem = extract(page, "Ж")

        self.assertEqual("GLYPH_TOO_SMALL", problem)

    def test_middle_dot_and_prime_are_small_marks(self) -> None:
        # HW-SFF-7.0 math signs: as little ink as a full stop or a quote.
        x, y = CELL[0], CELL[1]
        for character in ("·", "′"):
            with self.subTest(character=character):
                page = blank_page()
                if character == "·":
                    cv2.circle(page, px(x + 17, y + 20), 4, 0, -1)
                else:
                    cv2.line(page, px(x + 17, y + 11), px(x + 16, y + 14), 0, 4)

                _, problem = extract(page, character)

                self.assertIsNone(problem)

    def test_small_code_marks_are_accepted(self) -> None:
        x, y = CELL[0], CELL[1]
        strokes = {
            "~": ((x + 11, y + 18), (x + 14, y + 16), (x + 17, y + 18), (x + 20, y + 16)),
            "^": ((x + 12, y + 14), (x + 15, y + 10), (x + 18, y + 14)),
            "`": ((x + 14, y + 9), (x + 16, y + 12)),
        }
        for character, points in strokes.items():
            with self.subTest(character=character):
                page = blank_page()
                for start, end in zip(points, points[1:]):
                    cv2.line(page, px(*start), px(*end), 0, 5)

                glyph, problem = extract(page, character)

                self.assertIsNone(problem)
                self.assertIsNotNone(glyph)

    def test_empty_bar_cell_is_empty(self) -> None:
        _, problem = extract(blank_page(), "|")

        self.assertEqual("EMPTY_CELL", problem)


CURSIVE_CELL = (18.0, 42.0, 56.0, 33.0)


def cursive_cell(character: str) -> "Cell":
    x, y, width, height = CURSIVE_CELL
    return Cell(character, x, y, width, height, 24.0)


def joined_letter(page, entry_dx: float = 4.0, exit_dx: float = 26.0) -> None:
    """One joined letter: entry stroke from the left mark, a hump, a short
    exit tail on the baseline (about 20 mm wide, as written by hand)."""
    x, y = CURSIVE_CELL[0], CURSIVE_CELL[1]
    baseline = y + 24
    cv2.line(page, px(x + entry_dx, baseline), px(x + 12, baseline - 7), 0, 5)
    cv2.line(page, px(x + 12, baseline - 7), px(x + 20, baseline), 0, 5)
    cv2.line(page, px(x + 20, baseline), px(x + exit_dx, baseline - 1), 0, 5)


@unittest.skipUnless(DEPENDENCIES_AVAILABLE, "handwriting engine dependencies are not installed")
class CursiveExtractionTest(unittest.TestCase):
    def test_joined_letter_gets_entry_and_exit_on_the_baseline(self) -> None:
        page = blank_page()
        joined_letter(page)

        form, problem = _extract_cursive(page, cursive_cell("м"), cv2, np, skeletonize)

        self.assertIsNone(problem)
        assert form is not None
        entry, exit_point = form["cursive"]["entry"], form["cursive"]["exit"]
        self.assertLess(entry["x"], exit_point["x"])
        # baseline sits at the same height as in a print cell (≈ 714 units)
        self.assertAlmostEqual(entry["y"], exit_point["y"], delta=60)
        self.assertAlmostEqual(entry["y"], 714, delta=60)

    def test_letter_not_starting_at_the_entry_mark_is_rejected(self) -> None:
        page = blank_page()
        joined_letter(page, entry_dx=16.0)

        _, problem = _extract_cursive(page, cursive_cell("м"), cv2, np, skeletonize)

        self.assertEqual("CURSIVE_ANCHOR_MISSING", problem)

    def test_short_exit_tail_is_enough(self) -> None:
        page = blank_page()
        joined_letter(page, exit_dx=22.0)

        form, problem = _extract_cursive(page, cursive_cell("м"), cv2, np, skeletonize)

        self.assertIsNone(problem)
        assert form is not None
        self.assertLess(form["cursive"]["entry"]["x"], form["cursive"]["exit"]["x"])

    def test_exit_at_the_x_height_is_accepted(self) -> None:
        # «о», «в» join the next letter at the top of the small letters
        page = blank_page()
        x, y = CURSIVE_CELL[0], CURSIVE_CELL[1]
        baseline = y + 24
        cv2.line(page, px(x + 4, baseline), px(x + 12, baseline - 6), 0, 5)
        cv2.circle(page, px(x + 15, baseline - 3.5), int(3.5 * RENDER_DPI / 25.4), 0, 5)
        cv2.line(page, px(x + 15, baseline - 7), px(x + 24, baseline - 7), 0, 5)

        form, problem = _extract_cursive(page, cursive_cell("о"), cv2, np, skeletonize)

        self.assertIsNone(problem)
        assert form is not None
        self.assertLess(form["cursive"]["exit"]["y"], form["cursive"]["entry"]["y"])

    def test_descender_loop_close_to_the_frame_is_kept(self) -> None:
        # «д», «у»: the loop goes 7.5 mm below the baseline, 1.5 mm above the frame
        page = blank_page()
        joined_letter(page)
        x, y = CURSIVE_CELL[0], CURSIVE_CELL[1]
        baseline = y + 24
        cv2.line(page, px(x + 16, baseline), px(x + 14, baseline + 7.5), 0, 5)
        cv2.line(page, px(x + 14, baseline + 7.5), px(x + 18, baseline + 3), 0, 5)

        form, problem = _extract_cursive(page, cursive_cell("д"), cv2, np, skeletonize)

        self.assertIsNone(problem)
        assert form is not None

    def test_wide_capital_with_its_entry_stroke_is_one_letter(self) -> None:
        # «Ю», «Ө» with a long entry stroke reach about 33 mm
        page = blank_page()
        joined_letter(page, exit_dx=37.0)

        _, problem = _extract_cursive(page, cursive_cell("Ю"), cv2, np, skeletonize)

        self.assertIsNone(problem)

    def test_a_row_of_the_same_letter_is_rejected(self) -> None:
        # «аааааааа» across the whole line would be stored as one «а»
        page = blank_page()
        x, y = CURSIVE_CELL[0], CURSIVE_CELL[1]
        baseline = y + 24
        for start in range(4, 46, 6):
            cv2.line(page, px(x + start, baseline), px(x + start + 3, baseline - 6), 0, 5)
            cv2.line(page, px(x + start + 3, baseline - 6), px(x + start + 6, baseline), 0, 5)

        _, problem = _extract_cursive(page, cursive_cell("а"), cv2, np, skeletonize)

        self.assertEqual("CURSIVE_TOO_WIDE", problem)

    def test_empty_cursive_cell(self) -> None:
        _, problem = _extract_cursive(blank_page(), cursive_cell("м"), cv2, np, skeletonize)

        self.assertEqual("EMPTY_CELL", problem)


class TemplateQrProblemTest(unittest.TestCase):
    def test_tells_apart_why_a_page_qr_does_not_match(self) -> None:
        def problem(decoded: str) -> str | None:
            return _template_qr_problem(decoded, "HW-SFF-5.0", "AAAA", 3, 11)

        self.assertIsNone(problem("HWSFF|HW-SFF-5.0|AAAA|3|11"))
        self.assertEqual("TEMPLATE_QR_UNREADABLE", problem(""))
        self.assertEqual("TEMPLATE_REFERENCE_MISMATCH", problem("HWSFF|HW-SFF-5.0|BBBB|3|11"))
        self.assertEqual("TEMPLATE_VERSION_MISMATCH", problem("HWSFF|HW-SFF-4.0|AAAA|3|17"))
        self.assertEqual("TEMPLATE_PAGE_ORDER", problem("HWSFF|HW-SFF-5.0|AAAA|4|11"))


class AttachCursiveTest(unittest.TestCase):
    def test_joined_form_becomes_an_extra_variant(self) -> None:
        glyphs = [{"unicodeSequence": "м", "variants": [{"id": "default", "strokes": []}]}]
        form = {"unicodeSequence": "м", "strokes": [], "cursive": {"entry": {"x": 0, "y": 714}, "exit": {"x": 900, "y": 714}}}

        _attach_cursive(glyphs, [form])

        self.assertEqual(["default", "cursive"], [variant["id"] for variant in glyphs[0]["variants"]])
        self.assertIn("cursive", glyphs[0]["variants"][1])


if __name__ == "__main__":
    unittest.main()


class WrittenFormTest(unittest.TestCase):
    """Mirrors the compiler: connections drawn to the cell marks are squeezed."""

    def _variant(self, form: str | None = None) -> dict:
        cursive = {"entry": {"x": 0, "y": 714}, "exit": {"x": 600, "y": 680}}
        if form is not None:
            cursive["form"] = form
        return {
            "id": "cursive",
            "strokes": [
                {"points": [{"x": 320, "y": 500}, {"x": 320, "y": 714}, {"x": 480, "y": 714}, {"x": 480, "y": 500}], "closed": True},
                {"points": [{"x": 320, "y": 560}, {"x": 200, "y": 640}, {"x": 0, "y": 714}], "closed": False},
                {"points": [{"x": 480, "y": 700}, {"x": 600, "y": 680}], "closed": False},
            ],
            "cursive": cursive,
        }

    def test_connections_are_squeezed_and_the_body_kept(self) -> None:
        variant = self._variant()
        form = _written_form(variant)
        self.assertEqual(variant["strokes"][0]["points"], form["strokes"][0]["points"])
        # lead-in 320 wide, 154 high → max(60, 0.5 × 154) = 77; tail 20 high → 40
        self.assertAlmostEqual(form["entry"]["x"], 320 - 77, delta=0.5)
        self.assertEqual([714, 640, 560][::-1], [point["y"] for point in form["strokes"][1]["points"]])
        self.assertAlmostEqual(form["exit"]["x"], 480 + 40, delta=0.5)

    def test_form_is_chosen_by_the_place_in_the_word(self) -> None:
        glyph = {"variants": [{"id": "default", "strokes": []}, self._variant("medial"), {**self._variant("initial"), "id": "cursive-initial"}, {**self._variant("final"), "id": "cursive-final"}]}
        self.assertEqual("cursive-initial", _cursive_form(glyph, False, True)["id"])
        self.assertEqual("cursive", _cursive_form(glyph, True, True)["id"])
        self.assertEqual("cursive-final", _cursive_form(glyph, True, False)["id"])
        self.assertEqual("cursive-initial", _cursive_form(glyph, False, False)["id"])


@unittest.skipUnless(DEPENDENCIES_AVAILABLE, "handwriting engine dependencies are not installed")
class SmallCursiveCellTest(unittest.TestCase):
    def test_small_cell_letter_lands_on_the_print_baseline(self) -> None:
        # HW-SFF-6.0 middle form: 28 × 30 mm, baseline 21 mm under the top
        page = blank_page()
        x, y = 30.0, 50.0
        baseline = y + 21
        cv2.line(page, px(x + 3.5, baseline), px(x + 9, baseline - 7), 0, 5)
        cv2.line(page, px(x + 9, baseline - 7), px(x + 15, baseline), 0, 5)
        cv2.line(page, px(x + 15, baseline), px(x + 24.5, baseline - 1), 0, 5)
        small = Cell("м", x, y, 28.0, 30.0, 21.0, "medial")

        form, problem = _extract_cursive(page, small, cv2, np, skeletonize)

        self.assertIsNone(problem)
        assert form is not None
        self.assertEqual("medial", form["cursive"]["form"])
        # same baseline (≈ 714 units) as a print glyph or a 33 mm cursive cell
        self.assertAlmostEqual(form["cursive"]["entry"]["y"], 714, delta=40)
        self.assertLess(form["cursive"]["entry"]["x"], form["cursive"]["exit"]["x"])
