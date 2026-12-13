import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

try:
    import pypdfium2 as pdfium
    from PIL import Image, ImageDraw

    from template_spec import (
        CURSIVE_MARK_INSET_MM,
        PAGE_HEIGHT_MM,
        PAGE_WIDTH_MM,
        CURSIVE_TEMPLATE_VERSION,
        FORM_TEMPLATE_VERSION,
        SCRIPT_TEMPLATE_VERSION,
        SEVEN_X_HEIGHT_MM,
        TEMPLATE_VERSION,
        all_cursive_characters,
        control_page_number,
        control_tops_mm,
        is_cursive_cell,
        pages,
    )
    from worker import ProcessingError, generate_template, precheck_pdf, process_pdf

    DEPENDENCIES_AVAILABLE = True
except ImportError:
    DEPENDENCIES_AVAILABLE = False
    TEMPLATE_VERSION = ""
    CURSIVE_TEMPLATE_VERSION = ""
    FORM_TEMPLATE_VERSION = ""


@unittest.skipUnless(DEPENDENCIES_AVAILABLE, "handwriting engine dependencies are not installed")
class WorkerIntegrationTest(unittest.TestCase):
    def test_missing_pages_are_rejected_before_processing(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            incomplete = root / "incomplete.pdf"
            generate_template("TESTREFERENCE", template)
            document = pdfium.PdfDocument(str(template))
            first_page = document[0].render(scale=150 / 72).to_pil().convert("RGB")
            first_page.save(incomplete, "PDF", resolution=150)
            document.close()

            with self.assertRaises(ProcessingError) as raised:
                process_pdf(
                    incomplete,
                    "TESTREFERENCE",
                    root / "font.sff.json",
                    root / "preview.png",
                    root / "report.json",
                )

            self.assertEqual("PAGE_COUNT_MISMATCH", raised.exception.code)

    def test_foreign_template_reference_is_reported(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            generate_template("FIRSTREFERENCE", template)

            result = process_pdf(
                template,
                "OTHERREFERENCE",
                root / "font.sff.json",
                root / "preview.png",
                root / "report.json",
            )

            self.assertEqual("NEEDS_CORRECTION", result["status"])
            self.assertTrue(
                any(
                    problem["code"] == "TEMPLATE_REFERENCE_MISMATCH"
                    for problem in result["problems"]
                )
            )

    def test_blank_template_reports_real_empty_cells(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            generate_template("TESTREFERENCE", template)

            result = process_pdf(
                template,
                "TESTREFERENCE",
                root / "font.sff.json",
                root / "preview.png",
                root / "report.json",
            )

            self.assertEqual("NEEDS_CORRECTION", result["status"])
            self.assertEqual(0, result["glyphCount"])
            self.assertTrue(
                any(problem["code"] == "EMPTY_CELL" for problem in result["problems"])
            )

    def test_grey_cursive_samples_are_not_read_as_handwriting(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            generate_template("TESTREFERENCE", template, SCRIPT_TEMPLATE_VERSION)
            self.assertIn(b"MarckScript", template.read_bytes())

            result = process_pdf(
                template,
                "TESTREFERENCE",
                root / "font.sff.json",
                root / "preview.png",
                root / "report.json",
            )

            self.assertEqual("NEEDS_CORRECTION", result["status"])
            self.assertEqual(0, result["glyphCount"])

    def test_precheck_accepts_own_blank_template_by_markers_and_qr(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            generate_template("TESTREFERENCE", template)

            result = precheck_pdf(
                template, "TESTREFERENCE", root / "precheck.json", check_empty_cells=False
            )

            self.assertEqual("OK", result["status"], result["problems"])
            self.assertTrue((root / "precheck.json").is_file())
            self.assertEqual(
                ["precheck.json", "template.pdf"],
                sorted(path.name for path in root.iterdir()),
            )

    def test_precheck_reports_blank_cells_without_marker_problems(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            generate_template("TESTREFERENCE", template)

            result = precheck_pdf(template, "TESTREFERENCE", root / "precheck.json")

            self.assertEqual("NEEDS_CORRECTION", result["status"])
            self.assertEqual(
                ["TOO_MANY_EMPTY_CELLS"],
                [problem["code"] for problem in result["problems"]],
            )

    def test_precheck_rejects_foreign_reference(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            generate_template("FIRSTREFERENCE", template)

            result = precheck_pdf(
                template, "OTHERREFERENCE", root / "precheck.json", check_empty_cells=False
            )

            self.assertEqual("NEEDS_CORRECTION", result["status"])
            self.assertTrue(
                all(
                    problem["code"] == "TEMPLATE_REFERENCE_MISMATCH"
                    for problem in result["problems"]
                )
            )

    def test_precheck_reports_cropped_page_markers(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            cropped = root / "cropped.pdf"
            generate_template("TESTREFERENCE", template)
            document = pdfium.PdfDocument(str(template))
            images: list[Image.Image] = []
            for page_index in range(len(document)):
                image = document[page_index].render(scale=300 / 72).to_pil().convert("RGB")
                if page_index == 1:
                    draw = ImageDraw.Draw(image)
                    # Cut off the bottom of the page together with its markers.
                    draw.rectangle(
                        (0, int(image.height * 0.9), image.width, image.height),
                        fill="white",
                    )
                images.append(image)
            document.close()
            images[0].save(
                cropped, "PDF", save_all=True, append_images=images[1:], resolution=300
            )

            result = precheck_pdf(
                cropped, "TESTREFERENCE", root / "precheck.json", check_empty_cells=False
            )

            self.assertEqual("NEEDS_CORRECTION", result["status"])
            self.assertIn(
                {"page": 2, "character": None, "code": "MARKERS_NOT_FOUND"},
                result["problems"],
            )
            self.assertFalse(any(root.glob("*.sff.json")))

    def test_precheck_reports_page_count_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "template.pdf"
            incomplete = root / "incomplete.pdf"
            generate_template("TESTREFERENCE", template)
            document = pdfium.PdfDocument(str(template))
            first_page = document[0].render(scale=150 / 72).to_pil().convert("RGB")
            first_page.save(incomplete, "PDF", resolution=150)
            document.close()

            result = precheck_pdf(incomplete, "TESTREFERENCE", root / "precheck.json")

            self.assertEqual("NEEDS_CORRECTION", result["status"])
            self.assertEqual("PAGE_COUNT_MISMATCH", result["problems"][0]["code"])

    def _submission(self, root: Path, fill_cursive: bool, version: str = FORM_TEMPLATE_VERSION) -> Path:
        """Fills the generated template with synthetic pen strokes and scans it.

        Print cells get a «V»; cursive cells get one joined letter that starts
        at the left baseline mark and ends with a short tail, as instructed.
        """
        template = root / "template.pdf"
        submission = root / "submission.pdf"
        generate_template("TESTREFERENCE", template, version)
        document = pdfium.PdfDocument(str(template))
        page_specifications = pages(version)
        rendered: list[Image.Image] = []
        for page_index in range(len(document)):
            bitmap = document[page_index].render(scale=300 / 72)
            image = bitmap.to_pil().convert("RGB")
            draw = ImageDraw.Draw(image)
            scale_x = image.width / PAGE_WIDTH_MM
            scale_y = image.height / PAGE_HEIGHT_MM
            if page_index + 1 == control_page_number(version):
                for top in control_tops_mm(version):
                    draw.line(
                        (
                            (24 * scale_x, (top + 28) * scale_y),
                            (180 * scale_x, (top + 42) * scale_y),
                        ),
                        fill="black",
                        width=5,
                    )
            if page_index > 0:
                specification = (
                    page_specifications[page_index - 1]
                    if page_index <= len(page_specifications)
                    else None
                )
                for cell in specification.cells if specification is not None else ():
                    seven = cell.height_mm == 28.0
                    if is_cursive_cell(specification, cell) and seven:
                        if not fill_cursive:
                            continue
                        # HW-SFF-7.0-C: notebook-sized, lead-in from the
                        # baseline, two humps, a tail — no marks to follow
                        baseline = cell.y_mm + cell.baseline_mm
                        top = baseline - SEVEN_X_HEIGHT_MM
                        left = cell.x_mm + 6
                        points = (
                            (left * scale_x, baseline * scale_y),
                            ((left + 4) * scale_x, top * scale_y),
                            ((left + 7) * scale_x, baseline * scale_y),
                            ((left + 10) * scale_x, top * scale_y),
                            ((left + 13) * scale_x, baseline * scale_y),
                            ((left + 17) * scale_x, (baseline - 1) * scale_y),
                        )
                    elif seven:
                        baseline = cell.y_mm + cell.baseline_mm
                        points = (
                            ((cell.x_mm + 7) * scale_x, (baseline - 8) * scale_y),
                            ((cell.x_mm + 12) * scale_x, baseline * scale_y),
                            ((cell.x_mm + 18) * scale_x, (baseline - 8) * scale_y),
                        )
                    elif specification.cursive:
                        if not fill_cursive:
                            continue
                        baseline = cell.y_mm + cell.baseline_mm
                        # one letter: entry at the mark, two humps, short tail
                        left = cell.x_mm + CURSIVE_MARK_INSET_MM
                        points = (
                            (left * scale_x, baseline * scale_y),
                            ((left + 5) * scale_x, (baseline - 7) * scale_y),
                            ((left + 10) * scale_x, baseline * scale_y),
                            ((left + 15) * scale_x, (baseline - 7) * scale_y),
                            ((left + 20) * scale_x, baseline * scale_y),
                            ((left + 24) * scale_x, (baseline - 1) * scale_y),
                        )
                    else:
                        points = (
                            ((cell.x_mm + 7) * scale_x, (cell.y_mm + 12) * scale_y),
                            ((cell.x_mm + 16) * scale_x, (cell.y_mm + 27) * scale_y),
                            ((cell.x_mm + 27) * scale_x, (cell.y_mm + 12) * scale_y),
                        )
                    draw.line(points, fill="black", width=5, joint="curve")
            rendered.append(
                image.rotate(
                    0.8,
                    resample=Image.Resampling.BICUBIC,
                    fillcolor="white",
                )
            )
        document.close()
        rendered[0].save(
            submission,
            "PDF",
            save_all=True,
            append_images=rendered[1:],
            resolution=300,
        )
        return submission

    def test_synthetic_pen_strokes_produce_valid_sff_and_preview(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            submission = self._submission(root, fill_cursive=True)

            result = process_pdf(
                submission,
                "TESTREFERENCE",
                root / "font.sff.json",
                root / "preview.png",
                root / "report.json",
            )

            self.assertEqual(
                "WAITING_FOR_USER_APPROVAL",
                result["status"],
                result.get("problems", [])[:10],
            )
            self.assertTrue((root / "font.sff.json").is_file())
            self.assertTrue((root / "preview.png").is_file())
            self.assertTrue(result["cursiveRequested"])
            self.assertEqual(141, result["cursiveGlyphCount"])
            self.assertEqual(141, result["requiredCursiveGlyphCount"])
            self.assertEqual(176, result["glyphCount"])
            self.assertEqual("HW-SFF-6.0", result["templateVersion"])
            asset = json.loads((root / "font.sff.json").read_text(encoding="utf-8"))
            joined = {
                (glyph["unicodeSequence"], variant["id"]): variant
                for glyph in asset["glyphs"]
                for variant in glyph["variants"]
                if "cursive" in variant
            }
            self.assertEqual(set(all_cursive_characters()), {character for character, _ in joined})
            # a lowercase letter: start, middle and end of a word
            self.assertEqual("medial", joined[("м", "cursive")]["cursive"]["form"])
            self.assertEqual("initial", joined[("м", "cursive-initial")]["cursive"]["form"])
            self.assertEqual("final", joined[("м", "cursive-final")]["cursive"]["form"])
            self.assertNotIn(("ь", "cursive-initial"), joined)
            self.assertEqual("initial", joined[("М", "cursive")]["cursive"]["form"])
            for (character, _), variant in joined.items():
                anchors = variant["cursive"]
                form = anchors["form"]
                self.assertEqual(form != "initial", "entry" in anchors, character)
                self.assertEqual(form != "final" and character not in "ГПТ", "exit" in anchors, character)
                # anchors on the shared baseline (≈ 714 units)
                for anchor in ("entry", "exit"):
                    if anchor in anchors:
                        self.assertAlmostEqual(anchors[anchor]["y"], 714, delta=80)
                if "entry" in anchors and "exit" in anchors:
                    self.assertLess(anchors["entry"]["x"], anchors["exit"]["x"])
            # print forms stay the first variant
            for glyph in asset["glyphs"]:
                self.assertNotIn("cursive", glyph["variants"][0])

    def test_cursive_blank_7_0_c_finds_the_joins_without_marks(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            submission = self._submission(root, fill_cursive=True, version=SCRIPT_TEMPLATE_VERSION)

            result = process_pdf(
                submission,
                "TESTREFERENCE",
                root / "font.sff.json",
                root / "preview.png",
                root / "report.json",
            )

            self.assertEqual("WAITING_FOR_USER_APPROVAL", result["status"], result.get("problems", [])[:10])
            self.assertEqual(SCRIPT_TEMPLATE_VERSION, result["templateVersion"])
            self.assertTrue(result["cursiveRequested"])
            self.assertEqual(108, result["cursiveGlyphCount"])
            self.assertEqual(148, result["glyphCount"])
            asset = json.loads((root / "font.sff.json").read_text(encoding="utf-8"))
            glyphs = {glyph["unicodeSequence"]: glyph for glyph in asset["glyphs"]}
            # Cyrillic exists only in joined writing: two samples of a lowercase letter
            self.assertEqual(["cursive", "cursive-2"], [variant["id"] for variant in glyphs["м"]["variants"]])
            self.assertEqual(["cursive"], [variant["id"] for variant in glyphs["М"]["variants"]])
            for character in "мап":
                for variant in glyphs[character]["variants"]:
                    anchors = variant["cursive"]
                    self.assertEqual("free", anchors["form"])
                    self.assertAlmostEqual(anchors["entry"]["y"], 714, delta=80)
                    self.assertAlmostEqual(anchors["exit"]["y"], 714, delta=80)
                    self.assertLess(anchors["entry"]["x"], anchors["exit"]["x"])
            # a capital starts a word: no entry; «П» joins on from its right
            # leg, «Т» is never joined on
            self.assertNotIn("entry", glyphs["М"]["variants"][0]["cursive"])
            self.assertIn("exit", glyphs["П"]["variants"][0]["cursive"])
            # print characters are scaled to the x-height of the joined letters
            def height(glyph: dict) -> float:
                ys = [point["y"] for stroke in glyph["variants"][0]["strokes"] for point in stroke["points"]]
                return max(ys) - min(ys)
            self.assertAlmostEqual(height(glyphs["x"]), height(glyphs["а"]), delta=height(glyphs["а"]) * 0.25)

    def test_blank_cursive_pages_mean_print_only(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            submission = self._submission(root, fill_cursive=False)

            result = process_pdf(
                submission,
                "TESTREFERENCE",
                root / "font.sff.json",
                root / "preview.png",
                root / "report.json",
            )

            self.assertEqual("WAITING_FOR_USER_APPROVAL", result["status"], result.get("problems", [])[:10])
            self.assertFalse(result["cursiveRequested"])
            asset = json.loads((root / "font.sff.json").read_text(encoding="utf-8"))
            self.assertFalse(
                any("cursive" in variant for glyph in asset["glyphs"] for variant in glyph["variants"])
            )

    def test_template_sent_before_5_0_is_still_processed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            submission = self._submission(root, fill_cursive=False, version=CURSIVE_TEMPLATE_VERSION)

            result = process_pdf(
                submission,
                "TESTREFERENCE",
                root / "font.sff.json",
                root / "preview.png",
                root / "report.json",
            )

            self.assertEqual("WAITING_FOR_USER_APPROVAL", result["status"], result.get("problems", [])[:10])
            self.assertEqual(CURSIVE_TEMPLATE_VERSION, result["templateVersion"])
            self.assertEqual(169, result["glyphCount"])
            self.assertEqual([], result["missingGlyphs"])


if __name__ == "__main__":
    unittest.main()
