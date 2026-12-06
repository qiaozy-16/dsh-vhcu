"""OCR bridge: deterministic normalization tests (no PowerShell needed)."""

from __future__ import annotations

import unittest

from vhcu_daemon.ocr import normalize_text


class NormalizeTextTest(unittest.TestCase):
    def test_collapses_cjk_inter_character_spaces(self):
        self.assertEqual(normalize_text("导 出 完 成"), "导出完成")

    def test_keeps_english_words(self):
        self.assertEqual(normalize_text("Save  As 12345"), "Save  As 12345")

    def test_trims_edges_and_handles_none(self):
        self.assertEqual(normalize_text("  完成  "), "完成")
        self.assertEqual(normalize_text(None), "")


if __name__ == "__main__":
    unittest.main()
