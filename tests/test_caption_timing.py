"""Readable closing-caption timing safeguards."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pipeline


class ClosingCaptionTimingTests(unittest.TestCase):
    def test_short_closing_caption_includes_fade_clearance(self):
        text = "I'm updating your job description."
        self.assertAlmostEqual(pipeline.closing_caption_min_duration(text), 2.65)

    def test_longer_closing_caption_scales_with_reading_time(self):
        text = "This line needs ten words to read clearly at the close."
        expected = max(2.0, 0.5 + 0.3 * len(text.split())) + 0.65
        self.assertAlmostEqual(pipeline.closing_caption_min_duration(text), expected)

    def test_empty_text_needs_no_caption_time(self):
        self.assertEqual(pipeline.closing_caption_min_duration("  "), 0)


if __name__ == "__main__":
    unittest.main()
