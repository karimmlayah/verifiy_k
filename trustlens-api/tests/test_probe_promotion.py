"""Upgrade Uncertain → Consistent when caption cosine beats generic visual probes."""

from __future__ import annotations

import unittest

from fusion_score import (
    CLIP_PROBE_OUTPERFORM_MARGIN,
    CLIP_PROBE_PROMOTE_MIN_CLIP,
    promoted_status_if_clip_beats_probes,
)


class TestProbePromotion(unittest.TestCase):
    def test_promotes_when_caption_beats_probes(self) -> None:
        hyps = [
            {"label": "a photograph of a street road or cars", "cosine": 0.2473},
            {"label": "sports", "cosine": 0.22},
        ]
        s, p = promoted_status_if_clip_beats_probes(
            "Uncertain", False, 0.3118, hyps
        )
        self.assertTrue(p)
        self.assertEqual(s, "Consistent")
        self.assertGreaterEqual(0.3118, 0.2473 + CLIP_PROBE_OUTPERFORM_MARGIN)
        self.assertGreaterEqual(0.3118, CLIP_PROBE_PROMOTE_MIN_CLIP)

    def test_no_promote_when_fusion(self) -> None:
        s, p = promoted_status_if_clip_beats_probes("Uncertain", True, 0.40, [{"cosine": 0.2}])
        self.assertFalse(p)
        self.assertEqual(s, "Uncertain")

    def test_no_promote_when_margin_too_small(self) -> None:
        hyps = [{"label": "x", "cosine": 0.30}]
        s, p = promoted_status_if_clip_beats_probes("Uncertain", False, 0.32, hyps)
        self.assertFalse(p)


if __name__ == "__main__":
    unittest.main()
