import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

try:
    import numpy as np

    import worker
except ImportError:  # pragma: no cover - dependencies of the worker
    np = None


def leg_letter(character, width):
    """A joined letter of legs: up from the line, down, a hook to the right (font units)."""
    xs = np.linspace(0.0, width, 40)
    ys = 700.0 - 150.0 * np.abs(np.sin(np.linspace(0.0, 2 * np.pi, 40)))
    points = [{"x": float(x), "y": float(y)} for x, y in zip(xs, ys)]
    return {
        "unicodeSequence": character,
        "strokes": [{"points": points, "closed": False}],
        "cursive": {"entry": dict(points[0]), "exit": dict(points[-1]), "form": "free"},
    }


@unittest.skipIf(np is None, "worker dependencies are not installed")
class WordLetterTests(unittest.TestCase):
    def test_cuts_written_word_into_its_letters(self):
        cells = {"л": leg_letter("л", 120.0), "и": leg_letter("и", 120.0)}
        # the word «лил» written in one line, letters 160 units apart
        line = []
        for index in range(3):
            xs = np.linspace(0.0, 130.0, 60) + index * 160.0
            ys = 700.0 - 150.0 * np.abs(np.sin(np.linspace(0.0, 2 * np.pi, 60)))
            line.extend(zip(xs, ys))
        written = [np.array(line, dtype=float)]
        forms = worker._cut_word(written, "лил", cells, 150.0, 700.0, np)
        self.assertEqual([form["unicodeSequence"] for form in forms], ["л", "и", "л"])
        for form in forms:
            self.assertEqual(form["cursive"]["form"], "free")
            self.assertLess(form["cursive"]["entry"]["x"], form["cursive"]["exit"]["x"])

    def test_skips_letters_with_ovals(self):
        cells = {"о": leg_letter("о", 120.0)}
        written = [np.column_stack([np.linspace(0.0, 130.0, 60), 700.0 - 150.0 * np.abs(np.sin(np.linspace(0.0, 2 * np.pi, 60)))])]
        self.assertEqual(worker._cut_word(written, "о", cells, 150.0, 700.0, np), [])


class ExitStrokeLastTest(unittest.TestCase):
    def test_the_stroke_reaching_the_exit_is_written_last_towards_it(self):
        from worker import _exit_stroke_last

        left = {"points": [{"x": 120, "y": 700}, {"x": 250, "y": 460}]}
        right = {"points": [{"x": 320, "y": 440}, {"x": 400, "y": 625}]}
        bar = {"points": [{"x": 160, "y": 480}, {"x": 360, "y": 420}]}
        strokes = _exit_stroke_last([left, right, bar], {"x": 398, "y": 625})
        self.assertEqual([left, bar], strokes[:2])
        self.assertEqual({"x": 400, "y": 625}, strokes[-1]["points"][-1])


if __name__ == "__main__":
    unittest.main()
