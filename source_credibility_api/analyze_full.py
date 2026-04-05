"""
Orchestration: TrustLens CLIP (/analyze-context) + source credibility + fusion + Groq explanation.
"""

from __future__ import annotations

import logging
import os
from typing import Any

import httpx

from llm_analyzer import generate_devil_advocate, generate_explanation
from source_analyzer import SourceCredibilityReport, analyze_source
from trust_fusion import final_trust_decision

logger = logging.getLogger(__name__)

TRUSTLENS_BASE = (os.environ.get("TRUSTLENS_INTERNAL_URL") or "http://127.0.0.1:8000").rstrip("/")


async def run_analyze_full(
    image_bytes: bytes,
    filename: str,
    content_type: str | None,
    caption: str,
    post_url: str | None,
) -> dict[str, Any]:
    """
    1) POST image+caption to TrustLens analyze-context
    2) Source analysis on caption + optional URL (includes Groq inside analyze_source)
    3) final_trust_decision + generate_explanation
    """
    ct = content_type or "application/octet-stream"
    fn = filename or "upload.jpg"

    context_raw: dict[str, Any] = {}
    try:
        async with httpx.AsyncClient(timeout=180.0) as client:
            files = {"image": (fn, image_bytes, ct)}
            data = {"caption": caption}
            r = await client.post(f"{TRUSTLENS_BASE}/analyze-context", files=files, data=data)
            if r.status_code >= 400:
                context_raw = {
                    "status": "Uncertain",
                    "context_score": 0.5,
                    "confidence_level": "low",
                    "explanation": f"TrustLens HTTP {r.status_code}",
                    "reasoning": "",
                    "score_components": {},
                    "trustlens_error": r.text[:500],
                }
            else:
                context_raw = r.json()
    except Exception as e:
        logger.warning("TrustLens call failed: %s", e)
        context_raw = {
            "status": "Uncertain",
            "context_score": 0.5,
            "confidence_level": "low",
            "explanation": f"TrustLens injoignable ({TRUSTLENS_BASE}). Lance trustlens-api ou définis TRUSTLENS_INTERNAL_URL.",
            "reasoning": "",
            "score_components": {},
            "trustlens_error": str(e)[:500],
        }

    rep: SourceCredibilityReport = analyze_source(text=caption, url=post_url)
    src_dict: dict[str, Any] = {
        "source_trust": rep.source_trust,
        "risk_score": rep.risk_score,
        "confidence_level": rep.confidence_level,
        "details": rep.details,
        "explanation": rep.explanation,
    }

    decision = final_trust_decision(
        str(context_raw.get("status") or "Uncertain"),
        rep.source_trust,
        _f(context_raw.get("context_score")),
        rep.risk_score,
    )

    ctx_expl = generate_explanation(context_raw, src_dict)

    ctx_s = _f(context_raw.get("context_score"))
    conf = (ctx_s + (1.0 - rep.risk_score)) / 2.0
    conf = max(0.0, min(1.0, conf))

    llm_out = {
        "label": rep.details.get("groq_label"),
        "confidence": rep.details.get("groq_confidence"),
        "reason": rep.details.get("groq_reason"),
        "fallback": rep.details.get("groq_fallback"),
        "model": rep.details.get("groq_model"),
    }

    return {
        "final_verdict": decision.final_verdict,
        "confidence": round(conf, 4),
        "explanation": ctx_expl,
        "fusion_reasoning": decision.reasoning,
        "cross_module_flags": decision.cross_module_flags,
        "context": context_raw,
        "source": src_dict,
        "llm": llm_out,
        "devil_advocate": details.get("devil_advocate"),
    }


def _f(x: Any) -> float | None:
    try:
        return float(x) if x is not None else None
    except (TypeError, ValueError):
        return None
