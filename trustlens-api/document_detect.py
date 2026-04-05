"""
Heuristics to detect document-like images (certificates, awards, slides, screenshots).

Uses CLIP cosines against short visual probes (no extra training).
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from PIL import Image

# Probes tuned for text-heavy / formal layouts (CLIP ViT-B/32).
_DOCUMENT_CLIP_PROBES: list[str] = [
    "a certificate diploma or official award document with text",
    "a presentation slide or document with bullet points and text",
    "a screenshot of a computer or phone application with interface text",
    "a scanned document or letter with printed paragraphs",
]

# If the best probe cosine exceeds this, treat as document-like.
DOCUMENT_CLIP_THRESHOLD = 0.22

# If OCR yields at least this many alphanumeric characters, treat as document-like.
OCR_CHAR_FLOOR = 120

# Or at least this many word-like tokens from OCR.
OCR_TOKEN_FLOOR = 18


def count_ocr_tokens(ocr_text: str) -> int:
    import re

    return len(re.findall(r"[a-zA-ZÀ-ÿ]{3,}", ocr_text))


def is_document_like(
    image: "Image.Image",
    ocr_text: str,
    clip_cosines_for_probes: list[float],
) -> tuple[bool, float]:
    """
    Returns (document_like, best_document_probe_cosine).

    ``clip_cosines_for_probes`` must align with ``_DOCUMENT_CLIP_PROBES`` order.
    """
    best_probe = max(clip_cosines_for_probes) if clip_cosines_for_probes else -1.0
    ocr_len = len(ocr_text)
    tokens = count_ocr_tokens(ocr_text)

    doc = (
        best_probe >= DOCUMENT_CLIP_THRESHOLD
        or ocr_len >= OCR_CHAR_FLOOR
        or tokens >= OCR_TOKEN_FLOOR
    )
    return doc, best_probe


def document_probe_texts() -> list[str]:
    return list(_DOCUMENT_CLIP_PROBES)
