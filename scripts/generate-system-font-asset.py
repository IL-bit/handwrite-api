#!/usr/bin/env python3
"""Convert a pinned OpenType font into the project's deterministic SFF JSON.

This is a development-only tool. Production reads the checked-in JSON assets and
never downloads or parses TTF files. Curves are flattened to polylines with a
fixed maximum segment length so the same source font produces the same output.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
from typing import Any

from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont


SUPPORTED_CHARACTERS = (
    "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"
    "абвгдеёжзийклмнопрстуфхцчшщъыьэюя"
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    "ҢңӨөҮү"
    "0123456789"
    ".,!?:;-—()[]«»\"'№"
    "+−=×÷%√<>≤≥"
    "@#&/\\*_"
    "{}|~^$`"
)


Point = tuple[float, float]


def _distance(left: Point, right: Point) -> float:
    return math.hypot(right[0] - left[0], right[1] - left[1])


def _quadratic(start: Point, control: Point, end: Point, t: float) -> Point:
    inverse = 1.0 - t
    return (
        inverse * inverse * start[0]
        + 2 * inverse * t * control[0]
        + t * t * end[0],
        inverse * inverse * start[1]
        + 2 * inverse * t * control[1]
        + t * t * end[1],
    )


def _cubic(
    start: Point, first: Point, second: Point, end: Point, t: float
) -> Point:
    inverse = 1.0 - t
    return (
        inverse**3 * start[0]
        + 3 * inverse * inverse * t * first[0]
        + 3 * inverse * t * t * second[0]
        + t**3 * end[0],
        inverse**3 * start[1]
        + 3 * inverse * inverse * t * first[1]
        + 3 * inverse * t * t * second[1]
        + t**3 * end[1],
    )


class FlatteningPen(BasePen):
    def __init__(self, glyph_set: Any, maximum_segment: float) -> None:
        super().__init__(glyph_set)
        self.maximum_segment = maximum_segment
        self.contours: list[dict[str, Any]] = []
        self._points: list[Point] = []

    def _moveTo(self, point: Point) -> None:  # noqa: N802 - fontTools API
        self._points = [point]

    def _lineTo(self, point: Point) -> None:  # noqa: N802 - fontTools API
        self._append(point)

    def _qCurveToOne(self, control: Point, point: Point) -> None:  # noqa: N802
        start = self._points[-1]
        length = _distance(start, control) + _distance(control, point)
        steps = max(2, math.ceil(length / self.maximum_segment))
        for index in range(1, steps + 1):
            self._append(_quadratic(start, control, point, index / steps))

    def _curveToOne(  # noqa: N802 - fontTools API
        self, first: Point, second: Point, point: Point
    ) -> None:
        start = self._points[-1]
        length = (
            _distance(start, first)
            + _distance(first, second)
            + _distance(second, point)
        )
        steps = max(3, math.ceil(length / self.maximum_segment))
        for index in range(1, steps + 1):
            self._append(_cubic(start, first, second, point, index / steps))

    def _closePath(self) -> None:  # noqa: N802 - fontTools API
        self._finish(True)

    def _endPath(self) -> None:  # noqa: N802 - fontTools API
        self._finish(False)

    def _append(self, point: Point) -> None:
        if not self._points or _distance(self._points[-1], point) > 1e-7:
            self._points.append(point)

    def _finish(self, closed: bool) -> None:
        if closed and len(self._points) > 1:
            self._append(self._points[0])
        if len(self._points) > 1:
            self.contours.append({"closed": closed, "points": self._points})
        self._points = []


def _rounded(value: float) -> int | float:
    rounded = round(value, 3)
    return int(rounded) if rounded.is_integer() else rounded


def convert(source: Path, maximum_segment: float) -> dict[str, Any]:
    font = TTFont(source, lazy=False, recalcBBoxes=False, recalcTimestamp=False)
    cmap = font.getBestCmap() or {}
    glyph_set = font.getGlyphSet()
    units_per_em = int(font["head"].unitsPerEm)
    source_ascent = float(font["hhea"].ascent)
    source_descent = float(font["hhea"].descent)
    source_height = source_ascent - source_descent
    if source_height <= 0:
        raise ValueError("font has invalid vertical metrics")
    scale = units_per_em / source_height
    ascent = round(source_ascent * scale)
    descent = units_per_em - ascent
    glyphs: list[dict[str, Any]] = []
    missing: list[str] = []

    for character in SUPPORTED_CHARACTERS:
        glyph_name = cmap.get(ord(character))
        if glyph_name is None:
            missing.append(f"{character} (U+{ord(character):04X})")
            continue
        pen = FlatteningPen(glyph_set, maximum_segment / scale)
        glyph_set[glyph_name].draw(pen)
        if not pen.contours:
            missing.append(f"{character} (U+{ord(character):04X}, empty outline)")
            continue

        transformed: list[list[Point]] = [
            [
                (point[0] * scale, (source_ascent - point[1]) * scale)
                for point in contour["points"]
            ]
            for contour in pen.contours
        ]
        minimum_x = min(point[0] for contour in transformed for point in contour)
        x_offset = max(0.0, -minimum_x)
        transformed = [
            [(point[0] + x_offset, point[1]) for point in contour]
            for contour in transformed
        ]
        maximum_x = max(point[0] for contour in transformed for point in contour)
        minimum_y = min(point[1] for contour in transformed for point in contour)
        maximum_y = max(point[1] for contour in transformed for point in contour)
        source_advance = float(font["hmtx"].metrics[glyph_name][0]) * scale
        advance = max(source_advance + x_offset, maximum_x + units_per_em * 0.02)
        strokes = []
        for contour, points in zip(pen.contours, transformed, strict=True):
            strokes.append(
                {
                    "closed": bool(contour["closed"]),
                    "points": [
                        {"x": _rounded(point[0]), "y": _rounded(point[1])}
                        for point in points
                    ],
                }
            )
        glyphs.append(
            {
                "unicodeSequence": character,
                "advanceWidth": _rounded(advance),
                "boundingBox": {
                    "minX": _rounded(0 if minimum_x < 0 else minimum_x),
                    "minY": _rounded(minimum_y),
                    "maxX": _rounded(maximum_x),
                    "maxY": _rounded(maximum_y),
                },
                "variants": [{"id": "default", "strokes": strokes}],
            }
        )

    if missing:
        raise ValueError("font is missing required glyphs: " + ", ".join(missing))

    default_advance = sorted(glyph["advanceWidth"] for glyph in glyphs)[
        len(glyphs) // 2
    ]
    return {
        "schemaVersion": 1,
        "unitsPerEm": units_per_em,
        "ascent": ascent,
        "descent": descent,
        "defaultAdvance": default_advance,
        "glyphs": glyphs,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--font", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--expected-sha256", required=True)
    parser.add_argument("--maximum-segment", type=float, default=16.0)
    arguments = parser.parse_args()

    source_hash = hashlib.sha256(arguments.font.read_bytes()).hexdigest()
    if source_hash.lower() != arguments.expected_sha256.lower():
        raise ValueError(
            f"source checksum mismatch: expected {arguments.expected_sha256}, got {source_hash}"
        )
    asset = convert(arguments.font, arguments.maximum_segment)
    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(
        asset, ensure_ascii=False, indent=2, sort_keys=True, separators=(",", ": ")
    )
    arguments.output.write_text(serialized + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
