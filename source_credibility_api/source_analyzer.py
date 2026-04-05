"""
Source credibility: URL/domain heuristics, text behavior, Groq LLM (with heuristic fallback).
All scores are in [0, 1].
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal

from llm_analyzer import analyze_text_with_groq
from utils import (
    clamp01,
    count_repeated_words,
    domain_label_entropy,
    domain_suspicious_structure,
    extract_domain,
    hostname_has_suspicious_tld,
    url_uses_https,
)

# --- A. URL / domain ---------------------------------------------------------------------------

URL_KEYWORD_SUBSTRINGS = (
    "free",
    "click",
    "login",
    "verify",
    "bonus",
    "win",
    "crypto",
    "bank",
    "secure",
    "money",
    "earn",
    "fast",
    "guaranteed",
    "shocking",
    "breaking",
)

# Bonus: curated lists for demo / hackathon judges
TRUSTED_DOMAINS = frozenset(
    {
        "bbc.com",
        "bbc.co.uk",
        "nytimes.com",
        "reuters.com",
        "apnews.com",
        "theguardian.com",
        "npr.org",
        "who.int",
        "gov.uk",
        "europa.eu",
        "nih.gov",
        "cdc.gov",
    }
)

SUSPICIOUS_DOMAINS = frozenset(
    {
        "bit.ly",
        "tinyurl.com",
        "t.co",
        "goo.gl",
        "ow.ly",
        "is.gd",
    }
)


@dataclass
class UrlAnalysisResult:
    score: float
    signals: list[str] = field(default_factory=list)


def analyze_url_domain(url: str | None) -> UrlAnalysisResult:
    """
    url_risk_score in [0, 1]:
    - suspicious keyword in full URL string: +0.3 (once max for keywords block)
    - no HTTPS: +0.2
    - suspicious structure (long / digits / hyphens): +0.2
    - blacklist hit: floor at high risk
    - whitelist hit: strong discount
    """
    signals: list[str] = []
    score = 0.0

    if not url or not str(url).strip():
        return UrlAnalysisResult(0.0, ["No URL provided - URL risk not applied"])

    url_lower = url.lower()
    host, parse_err = extract_domain(url)
    trusted_host = bool(host and host in TRUSTED_DOMAINS)

    # Skip keyword scan on trusted news org paths (e.g. /verify/ in URL)
    keyword_hits = (
        []
        if trusted_host
        else [kw for kw in URL_KEYWORD_SUBSTRINGS if kw in url_lower]
    )
    if keyword_hits:
        score += 0.3
        signals.append(f"Suspicious URL keywords: {', '.join(keyword_hits[:5])}")

    if not url_uses_https(url):
        score += 0.2
        signals.append("URL does not use HTTPS")

    if parse_err:
        score += 0.15
        signals.append(parse_err)
    elif host:
        if trusted_host:
            score *= 0.15
            signals.append(f"Known trusted domain: {host}")
        elif host in SUSPICIOUS_DOMAINS or any(
            host == d or host.endswith("." + d) for d in SUSPICIOUS_DOMAINS
        ):
            score += 0.45
            signals.append(f"Short-link / commonly abused redirect domain: {host}")
        elif domain_suspicious_structure(host):
            score += 0.2
            signals.append("Suspicious domain structure (length, digits, or hyphens)")
        if hostname_has_suspicious_tld(host):
            score += 0.25
            signals.append("Suspicious TLD (.xyz, .click, .top, .biz, …)")
        _ent, ent_high = domain_label_entropy(host)
        if ent_high:
            score += 0.15
            signals.append(f"High subdomain entropy ({_ent}) — possible randomised domain")

    score = clamp01(score)
    if score < 0.05 and not signals:
        signals.append("No strong URL red flags detected")
    return UrlAnalysisResult(score, signals)


# --- B. Text behavior --------------------------------------------------------------------------

CLICKBAIT_PHRASES = (
    "shocking",
    "you won't believe",
    "you wont believe",
    "act now",
    "limited offer",
    "one weird trick",
    "doctors hate",
    "miracle cure",
    "guaranteed profit",
)


@dataclass
class TextBehaviorResult:
    score: float
    signals: list[str] = field(default_factory=list)


def analyze_text_behavior(text: str) -> TextBehaviorResult:
    """
    text_risk contributions (capped total in caller when merging with LLM):
    - >3 exclamation marks: +0.2
    - ALL CAPS (substantial portion): +0.2
    - clickbait phrase: +0.3 (once)
    - repeated words: +0.1 if present
    """
    signals: list[str] = []
    score = 0.0
    if not text or not str(text).strip():
        return TextBehaviorResult(0.0, ["Empty text - no writing-style signals"])

    t = text.strip()
    excl = t.count("!")
    if excl > 3:
        score += 0.2
        signals.append(f"Excessive exclamation marks ({excl})")

    letters = re.findall(r"[A-Za-z]", t)
    if len(letters) > 20:
        caps = sum(1 for c in letters if c.isupper())
        if caps / len(letters) > 0.7:
            score += 0.2
            signals.append("Large portion of letters in ALL CAPS")

    tl = t.lower()
    hit_phrases = [p for p in CLICKBAIT_PHRASES if p in tl]
    if hit_phrases:
        score += 0.3
        signals.append(f"Clickbait-style phrases: {', '.join(hit_phrases[:4])}")

    if count_repeated_words(t) >= 3:
        score += 0.1
        signals.append("Repeated words (possible spam pattern)")

    score = clamp01(score)
    if score < 0.05 and not signals:
        signals.append("No strong text-style red flags")
    return TextBehaviorResult(score, signals)


def groq_label_to_risk_numeric(label: str) -> float:
    """trusted → 0.1, suspicious → 0.5, high_risk → 0.85"""
    L = (label or "").lower().replace(" ", "_").strip()
    if "high" in L and "risk" in L:
        return 0.85
    if "suspicious" in L or "misleading" in L:
        return 0.5
    if "trust" in L:
        return 0.1
    return 0.5


# --- Combine & explain -------------------------------------------------------------------------


@dataclass
class SourceCredibilityReport:
    source_trust: Literal["Trusted", "Suspicious", "High Risk"]
    risk_score: float
    confidence_level: Literal["low", "medium", "high"]
    details: dict
    explanation: str


def _confidence_from_signals(n_url: int, n_text: int, risk: float) -> Literal["low", "medium", "high"]:
    """More triggered signals + clearer risk → higher confidence in the label."""
    total = n_url + n_text
    if risk < 0.2 or risk > 0.75:
        return "high" if total >= 2 else "medium"
    if 0.35 <= risk <= 0.55:
        return "medium"
    return "medium" if total >= 3 else "low"


def trust_label(risk: float) -> Literal["Trusted", "Suspicious", "High Risk"]:
    if risk < 0.3:
        return "Trusted"
    if risk < 0.6:
        return "Suspicious"
    return "High Risk"


def build_explanation(
    label: str,
    url_signals: list[str],
    text_signals: list[str],
    groq_summary: str,
    groq_fallback: bool,
) -> str:
    parts: list[str] = []

    if label == "Trusted":
        base = "Source appears reliable with no strong suspicious signals from URL and text heuristics."
    elif label == "Suspicious":
        base = "Mixed or moderate signals - review the source and claims carefully."
    else:
        base = "Multiple red flags suggest elevated misinformation or scam risk."

    parts.append(base)

    u = [s for s in url_signals if s and "No URL" not in s and "not applied" not in s]
    te = [s for s in text_signals if s and "Empty text" not in s]
    if u:
        parts.append("URL: " + "; ".join(u[:3]) + ("." if len(u) <= 3 else "…"))
    if te:
        parts.append("Text: " + "; ".join(te[:3]) + ("." if len(te) <= 3 else "…"))
    src = "heuristic fallback" if groq_fallback else "Groq LLM"
    parts.append(f"LLM ({src}): {groq_summary}")

    return " ".join(parts)


def analyze_source(text: str, url: str | None = None) -> SourceCredibilityReport:
    """
    text_combined = 0.4 * behavior + 0.6 * llm_risk (Groq label mapped to 0.1 / 0.5 / 0.85)
    risk_score = 0.5 * url_risk + 0.5 * text_combined
    """
    url_res = analyze_url_domain(url)
    beh = analyze_text_behavior(text)

    groq: dict[str, Any] = analyze_text_with_groq(text)
    llm_num = groq_label_to_risk_numeric(str(groq.get("label", "suspicious")))
    groq_fallback = bool(groq.get("fallback"))
    groq_summary = f"{groq.get('label')} (conf {float(groq.get('confidence', 0)):0.2f}) — {groq.get('reason', '')[:220]}"

    text_combined = clamp01(beh.score * 0.4 + llm_num * 0.6)

    url_risk = url_res.score
    risk_score = clamp01(url_risk * 0.5 + text_combined * 0.5)

    label = trust_label(risk_score)
    n_llm = 2 if not groq_fallback else 1
    conf = _confidence_from_signals(len(url_res.signals), len(beh.signals) + n_llm, risk_score)

    explanation = build_explanation(label, url_res.signals, beh.signals, groq_summary, groq_fallback)

    details = {
        "url_risk": round(url_risk, 4),
        "text_risk": round(text_combined, 4),
        "text_behavior_risk": round(beh.score, 4),
        "llm_text_risk": round(llm_num, 4),
        "llm_source": "groq" if not groq_fallback else "heuristic_fallback",
        "groq_label": groq.get("label"),
        "groq_confidence": round(float(groq.get("confidence", 0)), 4),
        "groq_reason": groq.get("reason"),
        "groq_fallback": groq_fallback,
        "groq_model": groq.get("model"),
        # compat UI ancienne
        "llm_simulated_tier": groq.get("label"),
        "llm_simulated_risk": round(llm_num, 4),
    }

    return SourceCredibilityReport(
        source_trust=label,
        risk_score=round(risk_score, 4),
        confidence_level=conf,
        details=details,
        explanation=explanation,
    )
