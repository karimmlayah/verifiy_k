"""French caption proxies for OpenAI CLIP scoring."""

from __future__ import annotations

import unittest

from clip_caption_adapter import captions_for_openai_clip_scoring, _glossary_english_proxy


class TestClipCaptionAdapter(unittest.TestCase):
    def test_glossary_rewrites_road_french(self) -> None:
        s = "Vue en plongée d'une chaussée en bitume avec marquages blancs et fissures sur l'asphalte"
        g = _glossary_english_proxy(s)
        self.assertIn("top-down", g.lower())
        self.assertRegex(g.lower(), r"asphalt|cracks|white")

    def test_french_caption_yields_multiple_variants(self) -> None:
        variants, labels, meta = captions_for_openai_clip_scoring(
            "Vue en plongée d'une chaussée en bitume avec marquages blancs"
        )
        self.assertGreaterEqual(len(variants), 2)
        self.assertIn("original", labels)
        self.assertIn("fr_glossary_en", labels)
        self.assertTrue(meta.get("clip_caption_likely_french"))

    def test_english_only_single_variant(self) -> None:
        variants, labels, meta = captions_for_openai_clip_scoring(
            "A cracked asphalt road with white lane markings seen from above"
        )
        self.assertEqual(len(variants), 1)
        self.assertEqual(labels, ["original"])
        self.assertFalse(meta.get("clip_caption_likely_french"))

    def test_long_english_adds_lead_snippet(self) -> None:
        long_en = (
            "The image shows an asphalt road viewed from above. "
            "The road has several lanes, separated by solid and broken white lines. "
            "Irregular cracks are clearly visible in the asphalt."
        )
        variants, labels, meta = captions_for_openai_clip_scoring(long_en)
        self.assertGreaterEqual(len(variants), 2)
        self.assertIn("en_short_lead", labels)
        self.assertFalse(meta.get("clip_caption_likely_french"))


if __name__ == "__main__":
    unittest.main()
