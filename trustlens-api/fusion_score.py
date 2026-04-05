"""
Fuse CLIP cosine, document detection, and OCR–caption overlap into one interpretable score.

Author note for hackathon handoff: Firas Haouas — multimodal fusion layer for TrustLens.

Thresholds are separate for **document-like** inputs so certificates with strong OCR
are not stuck at "Uncertain" solely because CLIP ≈ 0.35.
"""

from __future__ import annotations

from typing import Any, TYPE_CHECKING

if TYPE_CHECKING:
    from PIL import Image

# Map CLIP cosine [-1,1] to [0,1] for mixing
def _clip_to_unit(c: float) -> float:
    return max(0.0, min(1.0, (c + 1.0) / 2.0))


# --- Non-document path: bands on raw CLIP cosine ---
# Slightly below 0.30: long correct English captions often sit ~0.26–0.32 vs ViT-B/32.
CLIP_MISLEADING_LT = 0.28
CLIP_UNCERTAIN_LT = 0.55

# Long / specific captions often stay below CLIP_UNCERTAIN_LT even when they beat generic probes.
CLIP_PROBE_PROMOTE_MIN_CLIP = 0.30
CLIP_PROBE_OUTPERFORM_MARGIN = 0.045


def promoted_status_if_clip_beats_probes(
    status: str,
    used_fusion: bool,
    clip_cosine: float,
    top_hypotheses: list[dict[str, Any]] | None,
) -> tuple[str, bool]:
    """
    If Uncertain (CLIP-only path) but the user caption scores clearly above the best
    fixed visual probe, upgrade to Consistent. Returns (status, promoted_bool).
    """
    if used_fusion or status != "Uncertain" or not top_hypotheses:
        return status, False
    best_probe = max(float(h.get("cosine", -1.0)) for h in top_hypotheses)
    if clip_cosine < CLIP_PROBE_PROMOTE_MIN_CLIP:
        return status, False
    if clip_cosine < best_probe + CLIP_PROBE_OUTPERFORM_MARGIN:
        return status, False
    return "Consistent", True

# --- Document path: fused score in [0,1] is exposed as context_score (no −1..1 mapping) ---
# Weights when document_like (OCR + overlap matter more than ViT texture).
W_CLIP_DOC = 0.22
W_OCR_DOC = 0.68
W_EXTRA_DOC = 0.10  # reserved for rare boosts already inside combined_overlap

# If OCR–caption overlap is low, noisy OCR should not crush a decent CLIP cosine (LinkedIn previews, etc.).
OCR_WEAK_OVERLAP_LT = 0.30
CLIP_BLEND_FLOOR = 0.28  # only blend when CLIP cosine is at least this (weak but not trash)
BLEND_WEIGHT_CLIP_WHEN_OCR_WEAK = 0.40  # pull fused score toward clip_u by this fraction

FUSED_MISLEADING_LT = 0.32
FUSED_UNCERTAIN_LT = 0.56

# Below this, OCR does not support the caption enough to fuse (ads, UI stills, watermarks only).
OCR_FUSION_MIN_OVERLAP = 0.05


def fuse_multimodal_scores(
    clip_cosine: float,
    document_like: bool,
    ocr_text: str,
    overlap_metrics: dict[str, Any],
) -> dict[str, Any]:
    """
    Build fused [0,1] score. When OCR fusion runs, ``context_score`` equals ``fused_01`` (0–1).
    When ``document_like`` is False, ``context_score`` equals ``clip_cosine`` ([-1,1]) and
    classification uses CLIP thresholds only.
    """
    clip_u = _clip_to_unit(clip_cosine)
    ocr_overlap = float(overlap_metrics.get("combined_overlap", 0.0))
    skipped_low_overlap = False

    if not document_like or not ocr_text.strip():
        fused_01 = clip_u
        used_fusion = False
    elif ocr_overlap < OCR_FUSION_MIN_OVERLAP:
        # Document-like (slide/UI probes) but OCR unrelated to meta caption → do not crush CLIP.
        fused_01 = clip_u
        used_fusion = False
        skipped_low_overlap = True
    else:
        used_fusion = True
        fused_raw = (
            W_CLIP_DOC * clip_u
            + W_OCR_DOC * ocr_overlap
            + W_EXTRA_DOC * min(1.0, float(overlap_metrics.get("rare_boost", 0.0)) * 2.5)
        )
        fused_raw = max(0.0, min(1.0, fused_raw))
        if ocr_overlap < OCR_WEAK_OVERLAP_LT and clip_cosine >= CLIP_BLEND_FLOOR:
            a = BLEND_WEIGHT_CLIP_WHEN_OCR_WEAK
            fused_01 = (1.0 - a) * fused_raw + a * clip_u
            fused_01 = max(0.0, min(1.0, fused_01))
        else:
            fused_01 = fused_raw

    # Document+fusion: keep context_score on [0,1] so UI/API never show confusing negatives.
    context_score = fused_01 if used_fusion else clip_cosine

    return {
        "context_score": round(context_score, 6),
        "fused_score_01": round(fused_01, 6),
        "used_ocr_fusion": used_fusion,
        "clip_cosine": round(clip_cosine, 6),
        "clip_unit": round(clip_u, 6),
        "ocr_overlap_combined": round(ocr_overlap, 6),
        "weights": {
            "clip": W_CLIP_DOC if used_fusion else 1.0,
            "ocr_overlap": W_OCR_DOC if used_fusion else 0.0,
        },
        "ocr_fusion_skipped_low_overlap": skipped_low_overlap,
    }


def classify_from_scores(
    clip_cosine: float,
    document_like: bool,
    fused_01: float,
    used_fusion: bool,
) -> tuple[str, str]:
    """Returns (status, confidence_level)."""
    if used_fusion:
        s = fused_01
        if s < FUSED_MISLEADING_LT:
            return "Misleading", "low"
        if s < FUSED_UNCERTAIN_LT:
            return "Uncertain", "medium"
        return "Consistent", "high"

    c = clip_cosine
    if c < CLIP_MISLEADING_LT:
        return "Misleading", "low"
    if c < CLIP_UNCERTAIN_LT:
        return "Uncertain", "medium"
    return "Consistent", "high"


def build_fusion_reasoning(
    status: str,
    clip_cosine: float,
    document_like: bool,
    used_fusion: bool,
    fused_01: float,
    ocr_overlap: float,
    ocr_len: int,
) -> str:
    base = f"CLIP image–text cosine={round(clip_cosine, 4)}."
    if not used_fusion:
        if document_like and ocr_len == 0:
            return (
                base + " Image looks document-like but OCR returned no text (set API_NINJAS_KEY in .env and/or "
                "install Tesseract + pytesseract). Decision uses CLIP-only thresholds."
            )
        if document_like and ocr_len > 0 and ocr_overlap < OCR_FUSION_MIN_OVERLAP:
            return (
                base + f" Document-like layout, but OCR–caption overlap is negligible "
                f"(≈{round(ocr_overlap, 3)} < {OCR_FUSION_MIN_OVERLAP}); fusion skipped (typical for ads or "
                "cinematic stills vs marketing text). CLIP-only thresholds apply."
            )
        return (
            base
            + f" Non-document mode: thresholds [{CLIP_MISLEADING_LT}, {CLIP_UNCERTAIN_LT}) on raw cosine."
        )

    return (
        f"{base} Document-like image: fused score={round(fused_01, 3)} on [0,1] (same as context_score in fusion mode). "
        f"OCR–caption overlap≈{round(ocr_overlap, 3)}. "
        f"If OCR overlap is low but CLIP≥{CLIP_BLEND_FLOOR}, the fusion is pulled toward CLIP to avoid false Misleading. "
        f"Thresholds on fused [0,1]: below {FUSED_MISLEADING_LT} Misleading, below {FUSED_UNCERTAIN_LT} Uncertain."
    )


def build_fusion_explanation(status: str, caption: str, used_fusion: bool, ocr_overlap: float) -> str:
    """Short user-facing explanation (English for API consistency)."""
    h = sum(ord(c) for c in caption[:120]) % 2
    if used_fusion and status == "Consistent":
        return (
            "OCR text from the image aligns with the caption; multimodal fusion (CLIP + OCR overlap) "
            "supports consistency for this document-like image."
        )
    if used_fusion and status == "Uncertain" and ocr_overlap >= 0.35:
        return (
            "Document-like image with partial OCR–caption overlap; CLIP alone would be weaker on text-heavy layouts."
        )
    if used_fusion and status == "Uncertain" and ocr_overlap < 0.30:
        return (
            "Document-like preview with modest OCR match to the caption; score blends CLIP and OCR so a decent "
            "image–text cosine is not over-penalized when extracted text is incomplete."
        )
    if status == "Misleading":
        return [
            "The caption does not match the visual content.",
            "Low semantic alignment detected between image and text.",
        ][h]
    if status == "Uncertain":
        return [
            "The image is only partially related to the caption.",
            "Weak or ambiguous alignment between visual and textual content.",
        ][h]
    return [
        "The image and caption are semantically aligned.",
        "Strong correspondence between visual content and description.",
    ][h]
