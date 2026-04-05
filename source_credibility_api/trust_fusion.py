"""
Cross-module fusion: CLIP context (TrustLens) + source credibility.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

FinalVerdict = Literal["Trusted", "Suspicious", "Misleading"]


@dataclass
class FinalTrustDecision:
    final_verdict: FinalVerdict
    reasoning: str
    cross_module_flags: list[str]


def final_trust_decision(
    context_status: str,
    source_trust: str,
    context_score: float | None = None,
    source_risk: float | None = None,
) -> FinalTrustDecision:
    """
    context_status: Consistent | Misleading | Uncertain (TrustLens)
    source_trust: Trusted | Suspicious | High Risk
    """
    flags: list[str] = []
    cs = (context_status or "").strip()
    st = (source_trust or "").strip()

    if cs == "Misleading" and st == "Trusted":
        flags.append("trusted source but misleading context")
    if cs == "Consistent" and st == "High Risk":
        flags.append("content may be correct but source is suspicious")

    parts = []

    # Verdict priority: explicit misleading context; then high source risk; then uncertain mixes
    if cs == "Misleading":
        verdict: FinalVerdict = "Misleading"
        parts.append("La légende et l’image semblent peu alignées (signal contextuel fort).")
    elif st == "High Risk":
        verdict = "Misleading" if cs != "Consistent" else "Suspicious"
        parts.append("La source texte/URL présente des signaux à risque élevé.")
        if cs == "Consistent":
            parts.append("Malgré une cohérence image–texte, méfiance vis-à-vis de l’origine.")
    elif st == "Suspicious":
        verdict = "Suspicious"
        parts.append("Source ou style de texte douteux ; prudence recommandée.")
        if cs == "Uncertain":
            parts.append("Le contexte image–légende reste indécis.")
    else:
        # source Trusted
        if cs == "Consistent":
            verdict = "Trusted"
            parts.append("Cohérence image–légende correcte et source peu suspecte d’après les heuristiques.")
        elif cs == "Uncertain":
            verdict = "Suspicious"
            parts.append("Source acceptable mais alignement image–texte incertain.")
        else:
            verdict = "Misleading"
            parts.append("Source jugée fiable sur le texte/URL, mais le contexte visuel contredit la légende.")

    reasoning = " ".join(parts)
    if flags:
        reasoning += " Flags: " + "; ".join(flags) + "."

    return FinalTrustDecision(final_verdict=verdict, reasoning=reasoning, cross_module_flags=flags)


def context_dict_for_fusion(clip_response: dict[str, Any]) -> dict[str, Any]:
    """Subset safe to send to LLM explanation."""
    return {
        "status": clip_response.get("status"),
        "context_score": clip_response.get("context_score"),
        "confidence_level": clip_response.get("confidence_level"),
        "explanation": (clip_response.get("explanation") or "")[:400],
    }


def source_dict_for_fusion(report_dict: dict[str, Any]) -> dict[str, Any]:
    return {
        "source_trust": report_dict.get("source_trust"),
        "risk_score": report_dict.get("risk_score"),
        "confidence_level": report_dict.get("confidence_level"),
        "details": report_dict.get("details"),
        "explanation": (report_dict.get("explanation") or "")[:400],
    }
