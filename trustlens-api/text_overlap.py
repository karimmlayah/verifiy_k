"""
Caption ↔ OCR text overlap and rule-based boosts (certificates, roles, orgs).

Modular tokenization and Jaccard-style overlap in [0, 1].
"""

from __future__ import annotations

import re
import unicodedata

_STOP = frozenset(
    "the a an and or for with from that this your you our are was were been being "
    "have has had not but what when where which who will can could should would "
    "this these those them their there then than also into onto per via".split()
)

# Rare / high-signal terms for certificates & professional context (lowercase).
_CERTIFICATE_TERMS: frozenset[str] = frozenset(
    """
    certificate certified certification diploma degree award achievement completion
    accreditation license licence credential honors honours distinction merit excellence
    granted conferred presented issued signature authorized authorised validation
    """.split()
)

_ROLE_TERMS: frozenset[str] = frozenset(
    """
    director manager engineer developer analyst scientist researcher professor
    president founder ceo cto cfo chair vice senior junior lead head chief
    officer specialist consultant associate fellow ambassador
    """.split()
)

_ORG_HINTS: frozenset[str] = frozenset(
    """
    university institute academy college school foundation association society
    council board department ministry corporation inc llc ltd gmbh sa sas
    """.split()
)


def _normalize(s: str) -> str:
    s = unicodedata.normalize("NFKD", s)
    s = s.lower()
    s = re.sub(r"&#?\w+;", " ", s)
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def tokenize(s: str) -> set[str]:
    s = _normalize(s)
    return {w for w in s.split() if len(w) >= 3 and w not in _STOP}


def jaccard_overlap(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    union = len(a | b)
    return inter / union if union else 0.0


def substring_coverage(ocr_norm: str, caption_norm: str, min_len: int = 5) -> float:
    """Share of caption tokens that appear as substrings in OCR (handles OCR splits)."""
    cap_words = [w for w in caption_norm.split() if len(w) >= min_len]
    if not cap_words:
        return 0.0
    hits = sum(1 for w in cap_words if w in ocr_norm)
    return hits / len(cap_words)


def exact_phrase_boost(ocr_raw: str, caption_raw: str) -> float:
    """Boost [0, ~0.25] when multi-word spans of the caption appear verbatim in OCR."""
    ocr_l = _normalize(ocr_raw)
    cap_l = _normalize(caption_raw)
    words = cap_l.split()
    if len(words) < 4:
        return 0.0
    boost = 0.0
    for n in (4, 3):
        for i in range(0, len(words) - n + 1):
            phrase = " ".join(words[i : i + n])
            if len(phrase) >= 12 and phrase in ocr_l:
                boost += 0.08
    return min(0.25, boost)


def rare_term_boost(ocr_tokens: set[str], caption_tokens: set[str]) -> float:
    """Extra weight when specialized lexicon appears in both sides."""
    cap = caption_tokens
    ocr = ocr_tokens
    hits = 0
    for bucket in (_CERTIFICATE_TERMS, _ROLE_TERMS, _ORG_HINTS):
        if (cap & bucket) and (ocr & bucket):
            hits += 1
    return min(0.22, hits * 0.08)


def compute_text_alignment(ocr_text: str, caption: str) -> dict[str, float | int]:
    """
    Returns overlap metrics in [0,1] plus diagnostics.

    ``combined_overlap`` is the main OCR–caption similarity used in fusion.
    """
    if not ocr_text.strip():
        return {
            "combined_overlap": 0.0,
            "jaccard": 0.0,
            "substring_coverage": 0.0,
            "phrase_boost": 0.0,
            "rare_boost": 0.0,
            "ocr_char_count": 0,
            "ocr_token_count": 0,
        }

    ot = tokenize(ocr_text)
    ct = tokenize(caption)
    jac = jaccard_overlap(ot, ct)
    ocr_n = _normalize(ocr_text)
    cap_n = _normalize(caption)
    sub = substring_coverage(ocr_n, cap_n)
    phrase = exact_phrase_boost(ocr_text, caption)
    rare = rare_term_boost(ot, ct)

    # Weighted blend: Jaccard + substring agreement + boosts (capped).
    combined = min(
        1.0,
        0.45 * jac + 0.35 * sub + phrase + rare,
    )

    return {
        "combined_overlap": float(combined),
        "jaccard": float(jac),
        "substring_coverage": float(sub),
        "phrase_boost": float(phrase),
        "rare_boost": float(rare),
        "ocr_char_count": len(ocr_text),
        "ocr_token_count": len(ot),
    }
