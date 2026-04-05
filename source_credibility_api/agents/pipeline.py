"""
Orchestration agent → agent : pipeline multimodal (/analyze-full) et helpers.
"""

from __future__ import annotations

import inspect
import logging
import os
from typing import Any

import httpx

from llm_analyzer import generate_devil_advocate, generate_explanation
from source_analyzer import analyze_source
from trust_fusion import final_trust_decision

from .catalog import FULL_MULTIMODAL_AGENT_ORDER
from .state import FullPipelineState

logger = logging.getLogger(__name__)

TRUSTLENS_BASE = (os.environ.get("TRUSTLENS_INTERNAL_URL") or "http://127.0.0.1:8000").rstrip("/")


def _f(x: Any) -> float | None:
    try:
        return float(x) if x is not None else None
    except (TypeError, ValueError):
        return None


class TrustLensContextAgent:
    id = "trustlens_context"

    async def run(self, state: FullPipelineState) -> None:
        ct = state.content_type or "application/octet-stream"
        fn = state.filename or "upload.jpg"
        try:
            async with httpx.AsyncClient(timeout=180.0) as client:
                files = {"image": (fn, state.image_bytes, ct)}
                data = {"caption": state.caption}
                r = await client.post(f"{TRUSTLENS_BASE}/analyze-context", files=files, data=data)
                if r.status_code >= 400:
                    state.context_raw = {
                        "status": "Uncertain",
                        "context_score": 0.5,
                        "confidence_level": "low",
                        "explanation": f"TrustLens HTTP {r.status_code}",
                        "reasoning": "",
                        "score_components": {},
                        "trustlens_error": r.text[:500],
                    }
                else:
                    state.context_raw = r.json()
        except Exception as e:
            logger.warning("TrustLens call failed: %s", e)
            state.context_raw = {
                "status": "Uncertain",
                "context_score": 0.5,
                "confidence_level": "low",
                "explanation": (
                    f"TrustLens injoignable ({TRUSTLENS_BASE}). Lance trustlens-api ou définis TRUSTLENS_INTERNAL_URL."
                ),
                "reasoning": "",
                "score_components": {},
                "trustlens_error": str(e)[:500],
            }
        state.log_step(self.id)


class SourceCredibilityAgent:
    id = "source_credibility"

    def run(self, state: FullPipelineState) -> None:
        state.source_report = analyze_source(text=state.caption, url=state.post_url)
        state.log_step(self.id)


class DevilAdvocateAgent:
    id = "devil_advocate"

    def run(self, state: FullPipelineState) -> None:
        rep = state.source_report
        if rep is None:
            raise RuntimeError("DevilAdvocateAgent: source_report manquant")
        state.devil_advocate = generate_devil_advocate(
            rep.source_trust,
            rep.risk_score,
            state.caption,
            state.post_url,
            rep.explanation,
        )
        details_out = {**dict(rep.details), "devil_advocate": state.devil_advocate}
        state.source_dict = {
            "source_trust": rep.source_trust,
            "risk_score": rep.risk_score,
            "confidence_level": rep.confidence_level,
            "details": details_out,
            "explanation": rep.explanation,
        }
        state.log_step(self.id)


class FusionAgent:
    id = "fusion"

    def run(self, state: FullPipelineState) -> None:
        rep = state.source_report
        if rep is None:
            raise RuntimeError("FusionAgent: source_report manquant")
        state.fusion_decision = final_trust_decision(
            str(state.context_raw.get("status") or "Uncertain"),
            rep.source_trust,
            _f(state.context_raw.get("context_score")),
            rep.risk_score,
        )
        state.log_step(self.id)


class NarratorAgent:
    id = "narrator"

    def run(self, state: FullPipelineState) -> None:
        rep = state.source_report
        dec = state.fusion_decision
        if rep is None or dec is None:
            raise RuntimeError("NarratorAgent: état incomplet")
        state.explanation_text = generate_explanation(state.context_raw, state.source_dict)
        ctx_s = _f(state.context_raw.get("context_score"))
        if ctx_s is not None:
            conf = (ctx_s + (1.0 - rep.risk_score)) / 2.0
        else:
            conf = 1.0 - rep.risk_score
        state.combined_confidence = max(0.0, min(1.0, conf))
        state.llm_out = {
            "label": rep.details.get("groq_label"),
            "confidence": rep.details.get("groq_confidence"),
            "reason": rep.details.get("groq_reason"),
            "fallback": rep.details.get("groq_fallback"),
            "model": rep.details.get("groq_model"),
        }
        state.log_step(self.id)


FULL_MULTIMODAL_CHAIN: tuple[Any, ...] = (
    TrustLensContextAgent(),
    SourceCredibilityAgent(),
    DevilAdvocateAgent(),
    FusionAgent(),
    NarratorAgent(),
)


async def run_full_multimodal_pipeline(
    image_bytes: bytes,
    filename: str,
    content_type: str | None,
    caption: str,
    post_url: str | None,
) -> dict[str, Any]:
    state = FullPipelineState(
        image_bytes=image_bytes,
        filename=filename,
        content_type=content_type,
        caption=caption,
        post_url=post_url,
    )
    for agent in FULL_MULTIMODAL_CHAIN:
        if inspect.iscoroutinefunction(agent.run):
            await agent.run(state)
        else:
            agent.run(state)

    dec = state.fusion_decision
    if dec is None:
        raise RuntimeError("Pipeline incomplet : fusion_decision absent")

    return {
        "final_verdict": dec.final_verdict,
        "confidence": round(state.combined_confidence, 4),
        "explanation": state.explanation_text,
        "fusion_reasoning": dec.reasoning,
        "cross_module_flags": dec.cross_module_flags,
        "context": state.context_raw,
        "source": state.source_dict,
        "llm": state.llm_out,
        "devil_advocate": state.devil_advocate,
        "pipeline_agents": list(state.pipeline_log),
        "pipeline_order": list(FULL_MULTIMODAL_AGENT_ORDER),
    }


def merge_devil_advocate_into_details(
    details: dict[str, Any],
    verdict: str,
    risk: float,
    text: str,
    url: str | None,
    explanation: str,
) -> dict[str, Any]:
    """
    Étape « avocat du diable » après une analyse source seule (/analyze-source, /analyze-post-url).
    Même logique que DevilAdvocateAgent sans état pipeline complet.
    """
    da = generate_devil_advocate(verdict, risk, text, url, explanation)
    out = dict(details)
    out["devil_advocate"] = da
    return out
