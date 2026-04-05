"""
Groq (OpenAI-compatible) for text credibility + cross-modal explanations.
Fallback heuristics if GROQ_API_KEY missing or API error.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from collections import OrderedDict
from typing import Any

import httpx

logger = logging.getLogger(__name__)

GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"
DEFAULT_MODEL = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile").strip() or "llama-3.3-70b-versatile"

# LRU-ish cache: hash(text) -> groq dict
_groq_cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
_CACHE_MAX = 64


def _cache_key(text: str) -> str:
    return hashlib.sha256(text.strip()[:8000].encode("utf-8", errors="ignore")).hexdigest()


def _cache_get(key: str) -> dict[str, Any] | None:
    if key in _groq_cache:
        _groq_cache.move_to_end(key)
        return dict(_groq_cache[key])
    return None


def _cache_set(key: str, value: dict[str, Any]) -> None:
    _groq_cache[key] = value
    _groq_cache.move_to_end(key)
    while len(_groq_cache) > _CACHE_MAX:
        _groq_cache.popitem(last=False)


def _extract_json_object(raw: str) -> dict[str, Any] | None:
    """Parse JSON from model output; tolerate ```json fences."""
    s = raw.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", s, re.I)
    if fence:
        s = fence.group(1).strip()
    try:
        obj = json.loads(s)
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        m = re.search(r"\{[\s\S]*\}", s)
        if m:
            try:
                obj = json.loads(m.group(0))
                return obj if isinstance(obj, dict) else None
            except json.JSONDecodeError:
                pass
    return None


CREDIBILITY_PROMPT = """Analyze the following text and determine if it is trustworthy, suspicious, or misleading.
Consider:
* clickbait language
* emotional manipulation
* urgency or fear tactics
* credibility tone

Return JSON only (no markdown), exactly this shape:
{{"label": "trusted", "confidence": 0.85, "reason": "short explanation"}}
Use label exactly one of: trusted, suspicious, high_risk
confidence is a number from 0 to 1.

Text:
---
{text}
---
"""


def analyze_text_with_groq(text: str) -> dict[str, Any]:
    """
    Call Groq chat completions. Returns:
    { "label": "trusted"|"suspicious"|"high_risk", "confidence": float, "reason": str,
      "fallback": bool, "model": str|None }
    On failure: fallback=True and label/confidence/reason from heuristics.
    """
    text = (text or "").strip()
    if not text:
        return {
            "label": "trusted",
            "confidence": 0.5,
            "reason": "Empty text",
            "fallback": True,
            "model": None,
        }

    key = _cache_key(text)
    hit = _cache_get(key)
    if hit is not None:
        hit = dict(hit)
        hit["cached"] = True
        return hit

    api_key = (os.environ.get("GROQ_API_KEY") or "").strip()
    if not api_key:
        logger.warning("GROQ_API_KEY missing — using heuristic fallback for text LLM")
        return {**_heuristic_groq_shape(text), "fallback": True, "model": None}

    payload = {
        "model": DEFAULT_MODEL,
        "messages": [
            {
                "role": "system",
                "content": "You are a misinformation analyst. Reply with valid JSON only.",
            },
            {"role": "user", "content": CREDIBILITY_PROMPT.format(text=text[:12000])},
        ],
        "temperature": 0.2,
        "max_tokens": 400,
    }

    try:
        with httpx.Client(timeout=45.0) as client:
            r = client.post(
                GROQ_CHAT_URL,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json=payload,
            )
            r.raise_for_status()
            data = r.json()
    except Exception as e:
        logger.warning("Groq API error: %s", e)
        out = {**_heuristic_groq_shape(text), "fallback": True, "model": None}
        _cache_set(key, {k: v for k, v in out.items() if k != "cached"})
        return out

    try:
        raw_content = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError) as e:
        logger.warning("Groq unexpected shape: %s", e)
        out = {**_heuristic_groq_shape(text), "fallback": True, "model": None}
        return out

    parsed = _extract_json_object(raw_content)
    if not parsed:
        logger.warning("Groq JSON parse failed, raw=%s", raw_content[:200])
        out = {**_heuristic_groq_shape(text), "fallback": True, "model": DEFAULT_MODEL}
        return out

    label = str(parsed.get("label", "suspicious")).lower().strip().replace(" ", "_")
    if "high" in label and "risk" in label:
        label = "high_risk"
    elif "trust" in label:
        label = "trusted"
    else:
        label = "suspicious"

    conf = parsed.get("confidence", 0.6)
    try:
        conf = float(conf)
    except (TypeError, ValueError):
        conf = 0.6
    conf = max(0.0, min(1.0, conf))

    reason = str(parsed.get("reason", "Model assessment"))[:500]

    out = {
        "label": label,
        "confidence": conf,
        "reason": reason,
        "fallback": False,
        "model": DEFAULT_MODEL,
    }
    _cache_set(key, dict(out))
    return out


def _heuristic_groq_shape(text: str) -> dict[str, Any]:
    """Mirror Groq output shape using simple rules when API unavailable."""
    tl = text.lower()
    risk = 0.0
    bits = []
    if text.count("!") > 4:
        risk += 0.25
        bits.append("many exclamations")
    if any(x in tl for x in ("urgent", "act now", "limited offer", "shocking", "won't believe")):
        risk += 0.35
        bits.append("pressure/clickbait wording")
    if any(x in tl for x in ("disaster", "cover-up", "they don't want", "plandemic")):
        risk += 0.3
        bits.append("fear-style wording")
    if risk >= 0.55:
        label = "high_risk"
    elif risk >= 0.25:
        label = "suspicious"
    else:
        label = "trusted"
    return {
        "label": label,
        "confidence": 0.55,
        "reason": "Heuristic fallback (Groq unavailable): " + (", ".join(bits) or "no strong cues"),
    }


EXPLAIN_PROMPT = """Explain in simple French (2-4 sentences) why this content may or may not be trustworthy, based on:
* image-text alignment (context / CLIP)
* source credibility (URL + text heuristics + LLM text score)

Context summary (JSON):
{ctx}

Source summary (JSON):
{src}

Be concise and clear for a general audience. No bullet list."""


def generate_explanation(context_result: dict[str, Any], source_result: dict[str, Any]) -> str:
    """LLM synthesis; template fallback if Groq fails."""
    api_key = (os.environ.get("GROQ_API_KEY") or "").strip()
    ctx_j = json.dumps(context_result, ensure_ascii=False, default=str)[:3500]
    src_j = json.dumps(source_result, ensure_ascii=False, default=str)[:3500]

    if not api_key:
        return _template_explanation(context_result, source_result)

    payload = {
        "model": DEFAULT_MODEL,
        "messages": [
            {"role": "system", "content": "You write clear French explanations for a trust & safety demo."},
            {
                "role": "user",
                "content": EXPLAIN_PROMPT.format(ctx=ctx_j, src=src_j),
            },
        ],
        "temperature": 0.35,
        "max_tokens": 350,
    }

    try:
        with httpx.Client(timeout=40.0) as client:
            r = client.post(
                GROQ_CHAT_URL,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json=payload,
            )
            r.raise_for_status()
            data = r.json()
        text = data["choices"][0]["message"]["content"].strip()
        return text[:2000] if text else _template_explanation(context_result, source_result)
    except Exception as e:
        logger.warning("generate_explanation Groq error: %s", e)
        return _template_explanation(context_result, source_result)


def _template_explanation(ctx: dict[str, Any], src: dict[str, Any]) -> str:
    st = ctx.get("status", "?")
    ss = src.get("source_trust", "?")
    return (
        f"Analyse automatique (sans Groq) : le modèle image–texte indique « {st} », "
        f"tandis que la source texte/URL est classée « {ss} ». "
        "Si ces signaux divergent, vérifie la provenance du lien et le contexte avant de partager."
    )


DEVIL_PROMPT = """Tu es l'avocat du diable après un verdict automatique de crédibilité d'information.

Verdict: {verdict}
Score de risque (0 = fiable, 1 = dangereux): {risk:.3f}
URL: {url}
Synthèse du système: {explanation}
Texte / extrait analysé:
---
{text}
---

Réponds en JSON uniquement (pas de markdown), forme exacte:
{{"challenge": "...", "could_still_be_honest": "...", "could_still_be_deceptive": "...", "next_checks": "..."}}

Règles (français, phrases courtes):
- challenge: pourquoi remettre en cause le verdict (biais, manque de contexte).
- could_still_be_honest: si le verdict est sévère, pourquoi le contenu pourrait quand même être globalement honnête.
- could_still_be_deceptive: si le verdict est indulgent, pourquoi ça pourrait quand même tromper ou manquer de preuves.
- next_checks: 2 à 3 vérifications concrètes (croiser sources, date, auteur, etc.).
"""


def generate_devil_advocate(
    verdict: str,
    risk_score: float,
    text: str,
    url: str | None,
    explanation: str,
) -> dict[str, Any]:
    """
    Second passage LLM : contre-arguments structurés pour démo / jury.
    Retour: challenge, could_still_be_honest, could_still_be_deceptive, next_checks, fallback bool
    """
    api_key = (os.environ.get("GROQ_API_KEY") or "").strip()
    text = (text or "").strip()[:4000]
    expl = (explanation or "").strip()[:1200]
    url_s = (url or "").strip() or "(aucune)"

    empty = {
        "challenge": "",
        "could_still_be_honest": "",
        "could_still_be_deceptive": "",
        "next_checks": "",
        "fallback": True,
        "model": None,
    }

    if not api_key:
        return {
            **empty,
            "challenge": "Groq non configuré — pas de contre-analyse LLM.",
            "could_still_be_honest": "Vérifie manuellement si une source primaire (institution, étude) confirme l’affirmation.",
            "could_still_be_deceptive": "Même un ton neutre peut résumer une info incomplète ou décontextualisée.",
            "next_checks": "Recouper avec un second média indépendant ; vérifier la date et le contexte géographique.",
        }

    payload = {
        "model": DEFAULT_MODEL,
        "messages": [
            {
                "role": "system",
                "content": "Tu réponds uniquement avec un objet JSON valide, sans texte autour.",
            },
            {
                "role": "user",
                "content": DEVIL_PROMPT.format(
                    verdict=verdict,
                    risk=float(risk_score),
                    url=url_s,
                    explanation=expl,
                    text=text[:3500],
                ),
            },
        ],
        "temperature": 0.45,
        "max_tokens": 500,
    }

    try:
        with httpx.Client(timeout=50.0) as client:
            r = client.post(
                GROQ_CHAT_URL,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json=payload,
            )
            r.raise_for_status()
            data = r.json()
        raw_content = data["choices"][0]["message"]["content"]
    except Exception as e:
        logger.warning("generate_devil_advocate Groq error: %s", e)
        return {
            **empty,
            "challenge": f"Erreur API ({e!s}) — utilise les vérifications manuelles ci-dessous.",
            "could_still_be_honest": "Une source officielle ou une dépêche d’agence peut confirmer des faits simples.",
            "could_still_be_deceptive": "Les titres et extraits courts omettent souvent nuances et conditions.",
            "next_checks": "Ouvrir l’article entier ; chercher le même fait sur Reuters / AP / média local reconnu.",
        }

    parsed = _extract_json_object(raw_content)
    if not parsed:
        logger.warning("devil advocate JSON parse fail: %s", raw_content[:160])
        return {
            **empty,
            "challenge": "Réponse LLM non JSON — interpréter avec prudence.",
            "could_still_be_honest": raw_content[:400] if raw_content else "",
            "could_still_be_deceptive": "",
            "next_checks": "Croiser les sources ; vérifier l’URL et le domaine.",
        }

    def _s(k: str) -> str:
        v = parsed.get(k)
        return str(v).strip()[:1200] if v is not None else ""

    return {
        "challenge": _s("challenge"),
        "could_still_be_honest": _s("could_still_be_honest"),
        "could_still_be_deceptive": _s("could_still_be_deceptive"),
        "next_checks": _s("next_checks"),
        "fallback": False,
        "model": DEFAULT_MODEL,
    }


CLIP_DEVIL_PROMPT = """Tu es un expert en limites de CLIP (image–légende).

Statut TrustLens: {status}
Score contexte (nombre brut renvoyé par l'API): {score:.4f}
Fusion OCR utilisée: {used_ocr}
Légende / texte comparé:
---
{caption}
---

Réponds en JSON uniquement, forme exacte:
{{"clip_devil": "..."}}

Règles:
- Une seule phrase en français (max ~220 caractères).
- Explique quand CLIP peut se tromper : mèmes, ironie/sarcasme, contexte culturel, traduction FR→EN implicite, images ambiguës, documents mal lus par l'OCR si fusion.
- Ne répète pas le verdict comme vérité absolue.
"""


def generate_clip_devil_advocate(
    status: str,
    context_score: float,
    caption: str,
    used_ocr: bool,
) -> dict[str, Any]:
    """Mini « avocat du diable » pour les limites CLIP (démo jury)."""
    api_key = (os.environ.get("GROQ_API_KEY") or "").strip()
    cap = (caption or "").strip()[:2000]
    st = (status or "?").strip()[:80]

    empty: dict[str, Any] = {
        "clip_devil": "",
        "fallback": True,
        "model": None,
    }

    if not api_key:
        return {
            **empty,
            "clip_devil": (
                "CLIP aligne des embeddings visuels et textuels : il peut échouer sur l’ironie, les mèmes, "
                "le contexte culturel ou une légende traduite ; l’OCR sur document peut aussi brouiller le score."
            ),
        }

    payload = {
        "model": DEFAULT_MODEL,
        "messages": [
            {
                "role": "system",
                "content": "Tu réponds uniquement avec un objet JSON valide {\"clip_devil\": \"...\"}, sans markdown.",
            },
            {
                "role": "user",
                "content": CLIP_DEVIL_PROMPT.format(
                    status=st,
                    score=float(context_score),
                    used_ocr="oui" if used_ocr else "non",
                    caption=cap[:1800] or "(vide)",
                ),
            },
        ],
        "temperature": 0.4,
        "max_tokens": 180,
    }

    try:
        with httpx.Client(timeout=40.0) as client:
            r = client.post(
                GROQ_CHAT_URL,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json=payload,
            )
            r.raise_for_status()
            data = r.json()
        raw_content = data["choices"][0]["message"]["content"]
    except Exception as e:
        logger.warning("generate_clip_devil_advocate Groq error: %s", e)
        return {
            **empty,
            "clip_devil": (
                f"Erreur Groq ({e!s}) : garde en tête que CLIP ignore l’intention (sarcasme, mème) "
                "et que les légendes courtes ou traduites peuvent fausser le cosinus."
            ),
        }

    parsed = _extract_json_object(raw_content)
    if not parsed:
        return {
            **empty,
            "clip_devil": (raw_content or "").strip()[:400] or "Réponse LLM illisible — interpréter avec prudence.",
        }

    devil = str(parsed.get("clip_devil", "")).strip()[:400]
    if not devil:
        devil = (raw_content or "").strip()[:400] or (
            "Réponse modèle sans phrase utile — CLIP reste sensible au sarcasme, aux mèmes et aux légendes traduites."
        )
    return {
        "clip_devil": devil,
        "fallback": False,
        "model": DEFAULT_MODEL,
    }
