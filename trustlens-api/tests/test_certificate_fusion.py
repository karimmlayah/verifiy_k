"""
Unit tests for OCR–caption fusion (certificate / document path).

Firas Haouas — TrustLens multimodal scorer.
"""

from __future__ import annotations

import unittest

from text_overlap import compute_text_alignment
from fusion_score import (
    classify_from_scores,
    fuse_multimodal_scores,
    FUSED_UNCERTAIN_LT,
)


class TestCertificateFusion(unittest.TestCase):
    """Simulates low CLIP cosine with strong OCR–caption agreement (typical certificate case)."""

    def test_high_ocr_overlap_upgrades_despite_low_clip(self) -> None:
        caption = (
            "Certificate of Excellence awarded to Jane Doe by the OpenAI Institute "
            "for outstanding leadership in artificial intelligence research"
        )
        ocr = """
        CERTIFICATE OF EXCELLENCE
        This is to certify that Jane Doe has been awarded this certificate
        by the OpenAI Institute for outstanding leadership in artificial
        intelligence research and dedication to excellence.
        """.lower()

        overlap = compute_text_alignment(ocr, caption)
        self.assertGreater(
            overlap["combined_overlap"],
            0.45,
            "Fixture should yield strong combined OCR–caption overlap",
        )

        clip_cosine = 0.36  # falsely low for text-heavy layout (user-reported class of issue)
        fusion = fuse_multimodal_scores(
            clip_cosine,
            document_like=True,
            ocr_text=ocr,
            overlap_metrics=overlap,
        )

        self.assertTrue(fusion["used_ocr_fusion"])
        self.assertAlmostEqual(fusion["context_score"], fusion["fused_score_01"], places=5)
        self.assertGreater(
            fusion["fused_score_01"],
            FUSED_UNCERTAIN_LT,
            f"Fused score should exceed Consistent threshold ({FUSED_UNCERTAIN_LT})",
        )

        status, confidence = classify_from_scores(
            clip_cosine,
            True,
            fusion["fused_score_01"],
            fusion["used_ocr_fusion"],
        )
        self.assertEqual(status, "Consistent")
        self.assertEqual(confidence, "high")

    def test_non_document_uses_clip_only(self) -> None:
        fusion = fuse_multimodal_scores(
            0.40,
            document_like=False,
            ocr_text="",
            overlap_metrics={"combined_overlap": 0.0},
        )
        self.assertFalse(fusion["used_ocr_fusion"])
        self.assertAlmostEqual(fusion["context_score"], 0.40, places=5)
        status, _ = classify_from_scores(0.40, False, fusion["fused_score_01"], False)
        self.assertEqual(status, "Uncertain")

    def test_weak_ocr_blend_avoids_false_misleading(self) -> None:
        """LinkedIn-style preview: document-like, low OCR overlap, moderate CLIP cosine."""
        fusion = fuse_multimodal_scores(
            0.365,
            document_like=True,
            ocr_text="noisy fragment text",
            overlap_metrics={"combined_overlap": 0.22, "rare_boost": 0.0},
        )
        self.assertTrue(fusion["used_ocr_fusion"])
        self.assertAlmostEqual(fusion["context_score"], fusion["fused_score_01"], places=5)
        self.assertGreater(
            fusion["fused_score_01"],
            0.38,
            "Blend toward CLIP should lift fused score above misleading band",
        )
        status, _ = classify_from_scores(
            0.365,
            True,
            fusion["fused_score_01"],
            True,
        )
        self.assertEqual(status, "Uncertain")

    def test_negligible_overlap_skips_fusion(self) -> None:
        """Ad-style image: OCR may run but shares no words with LinkedIn meta text."""
        fusion = fuse_multimodal_scores(
            0.22,
            document_like=True,
            ocr_text="dreamstime watermark fragment",
            overlap_metrics={"combined_overlap": 0.0, "rare_boost": 0.0},
        )
        self.assertFalse(fusion["used_ocr_fusion"])
        self.assertTrue(fusion["ocr_fusion_skipped_low_overlap"])
        self.assertAlmostEqual(fusion["context_score"], 0.22, places=5)


if __name__ == "__main__":
    unittest.main()
