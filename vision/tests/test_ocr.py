"""OCR bridge: deterministic normalization tests (no PowerShell needed)."""

from __future__ import annotations

import unittest

from vhcu_daemon.ocr import _normalize_payload, normalize_text
from vhcu_daemon.httpframe import render_png
from vhcu_daemon.sources import FakeSource


class NormalizeTextTest(unittest.TestCase):
    def test_collapses_cjk_inter_character_spaces(self):
        self.assertEqual(normalize_text("导 出 完 成"), "导出完成")

    def test_keeps_english_words(self):
        self.assertEqual(normalize_text("Save  As 12345"), "Save  As 12345")

    def test_trims_edges_and_handles_none(self):
        self.assertEqual(normalize_text("  完成  "), "完成")
        self.assertEqual(normalize_text(None), "")

    def test_region_offsets_and_scale_words(self):
        payload = {
            "text": "x",
            "lines": [{"text": "x", "words": [{"text": "x", "x": 10, "y": 20, "w": 2, "h": 3}]}],
        }
        result = _normalize_payload(payload, 2.0, 3.0, offset_x=100.0, offset_y=200.0)
        word = result["lines"][0]["words"][0]
        self.assertEqual((word["x"], word["y"]), (120.0, 260.0))
        self.assertEqual((word["w"], word["h"]), (4.0, 9.0))


class RenderUpscaleTest(unittest.TestCase):
    def test_allow_upscale_doubles_output(self):
        frame = FakeSource(width=96, height=64).grab()
        png, out_w, out_h = render_png(frame, 0, 0, 96, 64, 192, allow_upscale=True)
        self.assertEqual((out_w, out_h), (192, 128))
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")


if __name__ == "__main__":
    unittest.main()
