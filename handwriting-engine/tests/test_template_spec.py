import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from template_spec import all_characters, pages


class TemplateSpecTest(unittest.TestCase):
    def test_symbols_are_unique_and_complete(self) -> None:
        characters = all_characters()
        self.assertEqual(len(characters), len(set(characters)))
        for character in "АаЁёҢңӨөҮү09—№√≤≥@#&/\\*_":
            self.assertIn(character, characters)

    def test_every_symbol_has_one_cell(self) -> None:
        cells = [cell.character for page in pages() for cell in page.cells]
        self.assertEqual(list(all_characters()), cells)


if __name__ == "__main__":
    unittest.main()
