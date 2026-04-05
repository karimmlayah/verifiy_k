"""
Adapt French (and similar) captions for OpenAI CLIP text encoder, which is English-biased.

When the user caption is likely French, we score CLIP against several English proxies and
take the **maximum** cosine so correct French descriptions are not falsely « Misleading ».

1. Offline phrase glossary (always, no network)
2. Optional machine translation via deep-translator (Google public endpoint), if installed and network works
"""

from __future__ import annotations

import logging
import os
import re
from typing import Any

logger = logging.getLogger(__name__)

# Longer phrases first
_GLOSSARY: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bvue\s+en\s+plongée\b", re.I), "top-down aerial view of"),
    (re.compile(r"\bvue\s+en\s+plongee\b", re.I), "top-down aerial view of"),
    (re.compile(r"\bplongée\b", re.I), "aerial view"),
    (re.compile(r"\bplongee\b", re.I), "aerial view"),
    (re.compile(r"\bmarquages?\s+blancs?\b", re.I), "white lane markings"),
    (re.compile(r"\bchaussée\b", re.I), "asphalt road"),
    (re.compile(r"\bchaussee\b", re.I), "asphalt road"),
    (re.compile(r"\bbitume\b", re.I), "asphalt"),
    (re.compile(r"\basphalte\b", re.I), "asphalt"),
    (re.compile(r"\bfissures?\b", re.I), "cracks"),
    (re.compile(r"\bbordure\b", re.I), "curb"),
    (re.compile(r"\bherbe\b", re.I), "grass"),
    (re.compile(r"\bbande\s+d'?herbe\b", re.I), "strip of grass"),
    (re.compile(r"\bnombreuses?\b", re.I), "many"),
    (re.compile(r"\bnombreux\b", re.I), "many"),
    (re.compile(r"\bsur\s+le\s+côté\b", re.I), "on the side"),
    (re.compile(r"\bsur\s+le\s+cote\b", re.I), "on the side"),
    (re.compile(r"\bvoies?\b", re.I), "traffic lane"),
]

_FR_HINT = re.compile(
    r"\b(le|la|les|des|une|un|avec|pour|dans|sur|sous|vue|plongée|plongee|chaussée|chaussee|"
    r"bitume|asphalte|marquages?|fissures?|bordure|herbe|côté|cote|nombreuses?|nombreux)\b",
    re.I,
)


def _likely_french(text: str) -> bool:
    t = text.strip()
    if len(t) < 12:
        return False
    if _FR_HINT.search(t):
        return True
    accents = sum(1 for c in t if c in "àâäéèêëîïôùûüçÀÂÄÉÈÊËÎÏÔÙÛÜÇ")
    return accents >= 2


def _glossary_english_proxy(text: str) -> str:
    s = text.strip()
    if not s:
        return s
    for pat, repl in _GLOSSARY:
        s = pat.sub(repl, s)
    s = re.sub(r"\s+", " ", s).strip(" ,.;")
    return s


def _english_lead_snippet(text: str, max_chars: int = 240) -> str | None:
    """
    CLIP text tower handles short template-like phrases better than long paragraphs.
    If the caption is long, add a first-sentence / lead clip as an extra scoring variant.
    """
    t = re.sub(r"\s+", " ", text.strip())
    if len(t) < 160 and len(t.split()) < 35:
        return None
    for sep in (". ", "? ", "! ", ".\n"):
        if sep in t:
            first = t.split(sep, 1)[0].strip(" .")
            if 25 <= len(first) <= 500:
                return first[:max_chars]
    cut = t[:max_chars]
    sp = cut.rfind(" ")
    return (cut[:sp] if sp > 40 else cut).strip()


def _translate_fr_en(text: str) -> str | None:
    if (os.environ.get("TRUSTLENS_CLIP_TRANSLATE") or "1").strip().lower() in (
        "0",
        "false",
        "off",
        "no",
    ):
        return None
    chunk = text.strip()[:4000]
    if not chunk:
        return None
    try:
        from deep_translator import GoogleTranslator

        out = GoogleTranslator(source="fr", target="en").translate(chunk)
        o = (out or "").strip()
        if o and o.lower() != chunk.lower():
            return o
    except Exception as e:
        logger.debug("CLIP caption translation skipped: %s", e)
    return None


def captions_for_openai_clip_scoring(
    user_caption: str,
) -> tuple[list[str], list[str], dict[str, Any]]:
    """
    Build text variants to embed with CLIP; caller should take **max** cosine vs image.

    Returns (variants, variant_labels, meta_for_score_components).
    """
    raw = user_caption.strip()
    if not raw:
        return [""], ["original"], {"clip_caption_mode": "empty"}

    variants: list[str] = [raw]
    labels: list[str] = ["original"]
    likely_fr = _likely_french(raw)

    if not likely_fr:
        lead = _english_lead_snippet(raw)
        lead_preview: str | None = None
        if lead and len(raw) - len(lead) > 20:
            variants.append(lead)
            labels.append("en_short_lead")
            lead_preview = lead[:220] + ("…" if len(lead) > 220 else "")
        return variants, labels, {
            "clip_caption_mode": "+".join(labels),
            "clip_caption_likely_french": False,
            "clip_caption_english_lead": lead_preview,
        }

    gloss = _glossary_english_proxy(raw)
    g_preview: str | None = None
    if gloss and gloss.lower() != raw.lower():
        variants.append(gloss)
        labels.append("fr_glossary_en")
        g_preview = gloss[:220] + ("…" if len(gloss) > 220 else "")

    tr = _translate_fr_en(raw)
    t_preview: str | None = None
    if tr:
        variants.append(tr)
        labels.append("translated_en")
        t_preview = tr[:220] + ("…" if len(tr) > 220 else "")

    return variants, labels, {
        "clip_caption_mode": "+".join(labels),
        "clip_caption_likely_french": True,
        "clip_caption_glossary_proxy": g_preview,
        "clip_caption_translated_preview": t_preview,
    }
