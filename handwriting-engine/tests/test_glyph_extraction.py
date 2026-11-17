import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

try:
    import cv2
    import numpy as np
    from skimage.morphology import skeletonize

    from template_spec import PAGE_HEIGHT_MM, PAGE_WIDTH_MM, Cell
    from worker import RENDER_DPI, _extract_glyph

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


if __name__ == "__main__":
    unittest.main()
