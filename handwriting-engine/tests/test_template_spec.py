import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from template_spec import (
    LEGACY_TEMPLATE_VERSION,
    TEMPLATE_VERSION,
    all_characters,
    all_cursive_characters,
    pages,
    template_page_count,
    version_for_page_count,
)


class TemplateSpecTest(unittest.TestCase):
    def test_symbols_are_unique_and_complete(self) -> None:
        characters = all_characters()
        self.assertEqual(len(characters), len(set(characters)))
        for character in "АаЁёҢңӨөҮү09—№√≤≥@#&/\\*_":
            self.assertIn(character, characters)

    def test_every_symbol_has_one_print_cell(self) -> None:
        cells = [cell.character for page in pages() if not page.cursive for cell in page.cells]
        self.assertEqual(list(all_characters()), cells)

    def test_every_russian_and_kyrgyz_letter_has_one_cursive_cell(self) -> None:
        cells = [cell.character for page in pages() if page.cursive for cell in page.cells]
        self.assertEqual(list(all_cursive_characters()), cells)
        self.assertEqual(len(cells), 72)
        self.assertFalse(any(character.isascii() for character in cells))

    def test_cursive_cells_share_the_print_baseline(self) -> None:
        print_cell = next(page for page in pages() if not page.cursive).cells[0]
        cursive_cell = next(page for page in pages() if page.cursive).cells[0]
        self.assertEqual(print_cell.baseline_mm, cursive_cell.baseline_mm)
        self.assertEqual(print_cell.height_mm, cursive_cell.height_mm)
        self.assertGreater(cursive_cell.width_mm, print_cell.width_mm)

    def test_legacy_templates_are_recognised_by_page_count(self) -> None:
        self.assertEqual(template_page_count(LEGACY_TEMPLATE_VERSION), 13)
        self.assertEqual(template_page_count(TEMPLATE_VERSION), 17)
        self.assertEqual(version_for_page_count(13), LEGACY_TEMPLATE_VERSION)
        self.assertEqual(version_for_page_count(17), TEMPLATE_VERSION)
        self.assertIsNone(version_for_page_count(14))
        self.assertFalse(any(page.cursive for page in pages(LEGACY_TEMPLATE_VERSION)))


if __name__ == "__main__":
    unittest.main()
