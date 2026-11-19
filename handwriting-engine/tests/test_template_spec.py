import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from template_spec import (
    CONTROL_BOX_HEIGHT_MM,
    CONTROL_BOX_TOP_OFFSET_MM,
    CURSIVE_TEMPLATE_VERSION,
    FLOW_TEMPLATE_VERSION,
    FORM_ALONE,
    FORM_FINAL,
    FORM_INITIAL,
    FORM_LEGACY,
    FORM_MEDIAL,
    LEGACY_TEMPLATE_VERSION,
    TEMPLATE_VERSION,
    all_characters,
    all_cursive_characters,
    control_page_number,
    control_tops_mm,
    cursive_cell_count,
    pages,
    template_page_count,
    version_for_page_count,
)

CODE_SYMBOLS = "{}|~^$`"


class TemplateSpecTest(unittest.TestCase):
    def test_symbols_are_unique_and_complete(self) -> None:
        characters = all_characters()
        self.assertEqual(len(characters), len(set(characters)))
        for character in "АаЁёҢңӨөҮү09—№√≤≥@#&/\\*_" + CODE_SYMBOLS:
            self.assertIn(character, characters)

    def test_template_covers_all_printable_ascii(self) -> None:
        characters = set(all_characters())
        missing = [chr(code) for code in range(0x21, 0x7F) if chr(code) not in characters]
        self.assertEqual([], missing)

    def test_every_symbol_has_one_print_cell(self) -> None:
        cells = [cell.character for page in pages() if not page.cursive for cell in page.cells]
        self.assertEqual(list(all_characters()), cells)

    def test_print_pages_are_filled_in_one_flow(self) -> None:
        print_pages = [page for page in pages() if not page.cursive]
        self.assertEqual(6, len(print_pages))
        self.assertEqual([30, 30, 30, 30, 30, 26], [len(page.cells) for page in print_pages])
        # a group continues on the same page instead of starting a new one
        self.assertIn("Символы для кода", print_pages[-1].groups)
        self.assertIn("Знаки препинания", print_pages[-1].groups)
        self.assertEqual(list(range(2, 12)), [page.page_number for page in pages()])

    def test_lowercase_letters_have_three_forms_and_capitals_one(self) -> None:
        cells = [(cell.character, cell.form) for page in pages() if page.cursive for cell in page.cells]
        self.assertEqual(141, len(cells))
        self.assertEqual(141, cursive_cell_count())
        self.assertEqual(
            [("а", FORM_INITIAL), ("а", FORM_MEDIAL), ("а", FORM_FINAL)],
            cells[:3],
        )
        # «ъ», «ы», «ь» never start a word
        for letter in "ъыь":
            self.assertEqual([FORM_MEDIAL, FORM_FINAL], [form for character, form in cells if character == letter])
        for letter in "ңөү":
            self.assertEqual([FORM_INITIAL, FORM_MEDIAL, FORM_FINAL], [form for character, form in cells if character == letter])
        capitals = {character: form for character, form in cells if character.isupper()}
        self.assertEqual(36, len(capitals))
        self.assertEqual({FORM_ALONE}, {capitals[letter] for letter in "ГПТ"})
        self.assertEqual({FORM_INITIAL}, {form for letter, form in capitals.items() if letter not in "ГПТ"})
        self.assertEqual(set(all_cursive_characters()), {character for character, _ in cells})

    def test_cursive_cells_are_small_and_packed(self) -> None:
        cursive_pages = [page for page in pages() if page.cursive]
        self.assertEqual(4, len(cursive_pages))
        self.assertEqual([42, 41, 40, 18], [len(page.cells) for page in cursive_pages])
        page = cursive_pages[0]
        # a row: two lowercase letters, start · middle · end each
        first_row = [cell for cell in page.cells if cell.y_mm == page.cells[0].y_mm]
        self.assertEqual(list("аааббб"), [cell.character for cell in first_row])
        for cell in (cell for page in cursive_pages for cell in page.cells):
            self.assertEqual((28.0, 30.0), (cell.width_mm, cell.height_mm))
            self.assertLessEqual(cell.x_mm + cell.width_mm, 210 - 14)
            self.assertGreaterEqual(cell.x_mm, 14)
            # clear of the bottom corner markers
            self.assertLessEqual(cell.y_mm + cell.height_mm, 297 - 14)
        # capitals follow the lowercase letters on the same page
        self.assertIn("Пропись: заглавные буквы", cursive_pages[2].groups)

    def test_cells_sent_before_6_0_have_one_form_per_letter(self) -> None:
        for version in (FLOW_TEMPLATE_VERSION, CURSIVE_TEMPLATE_VERSION):
            cells = [cell for page in pages(version) if page.cursive for cell in page.cells]
            self.assertEqual(list(all_cursive_characters()), [cell.character for cell in cells])
            self.assertEqual({FORM_LEGACY}, {cell.form for cell in cells})

    def test_cursive_cells_share_the_print_baseline(self) -> None:
        # 5.0 cursive cells have the print cell's height and baseline
        print_cell = next(page for page in pages(FLOW_TEMPLATE_VERSION) if not page.cursive).cells[0]
        cursive_cell = next(page for page in pages(FLOW_TEMPLATE_VERSION) if page.cursive).cells[0]
        self.assertEqual(print_cell.baseline_mm, cursive_cell.baseline_mm)
        self.assertEqual(print_cell.height_mm, cursive_cell.height_mm)
        self.assertGreater(cursive_cell.width_mm, print_cell.width_mm)

    def test_small_cursive_cells_leave_room_above_and_below_the_baseline(self) -> None:
        # 6.0 cells are lower; the worker maps them into the print frame
        cell = next(page for page in pages() if page.cursive).cells[0]
        self.assertGreaterEqual(cell.baseline_mm - 7.0, 14.0)  # capitals, «б», «в»
        self.assertGreaterEqual(cell.height_mm - cell.baseline_mm, 9.0)  # «д», «у» loops

    def test_versions_are_recognised_by_page_count(self) -> None:
        self.assertEqual(template_page_count(TEMPLATE_VERSION), 11)
        self.assertEqual(template_page_count(FLOW_TEMPLATE_VERSION), 11)
        self.assertEqual(template_page_count(CURSIVE_TEMPLATE_VERSION), 17)
        self.assertEqual(template_page_count(LEGACY_TEMPLATE_VERSION), 13)
        # 6.0 and 5.0 are told apart by the page QR; without it the current wins
        self.assertEqual(version_for_page_count(11), TEMPLATE_VERSION)
        self.assertEqual(version_for_page_count(17), CURSIVE_TEMPLATE_VERSION)
        self.assertEqual(version_for_page_count(13), LEGACY_TEMPLATE_VERSION)
        self.assertIsNone(version_for_page_count(14))
        self.assertFalse(any(page.cursive for page in pages(LEGACY_TEMPLATE_VERSION)))

    def test_templates_sent_before_5_0_keep_their_grid(self) -> None:
        for version in (CURSIVE_TEMPLATE_VERSION, LEGACY_TEMPLATE_VERSION):
            characters = all_characters(version)
            self.assertEqual(169, len(characters))
            self.assertFalse(set(CODE_SYMBOLS) & set(characters))
            print_pages = [page for page in pages(version) if not page.cursive]
            self.assertEqual(
                [30, 3, 30, 3, 26, 26, 6, 10, 17, 11, 7],
                [len(page.cells) for page in print_pages],
            )
            # each group still starts at the first cell of a page
            self.assertEqual("А", print_pages[0].cells[0].character)
            self.assertEqual("а", print_pages[2].cells[0].character)
            self.assertEqual("Ң", print_pages[6].cells[0].character)
            self.assertEqual((13.0, 42.0), (print_pages[6].cells[0].x_mm, print_pages[6].cells[0].y_mm))
            self.assertEqual(template_page_count(version), control_page_number(version))
            self.assertEqual((48.0, 136.0), control_tops_mm(version))

    def test_control_boxes_share_page_one_with_the_instructions(self) -> None:
        self.assertEqual(1, control_page_number())
        tops = control_tops_mm()
        # 12 instruction lines, 5.5 mm apart, start 45 mm from the top
        self.assertGreater(tops[0] - 4, 45 + 11 * 5.5)
        for upper, lower in zip(tops, tops[1:]):
            self.assertLess(upper + CONTROL_BOX_TOP_OFFSET_MM + CONTROL_BOX_HEIGHT_MM, lower - 4)


if __name__ == "__main__":
    unittest.main()
