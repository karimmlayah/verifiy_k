"""
TrustLens AI — Source Credibility API (FastAPI)
Endpoints: /analyze-source, /analyze-post-url, /analyze-full, /batch-watch, + Groq « avocat du diable ».
"""

from __future__ import annotations

import base64
import os
from pathlib import Path

try:
    from dotenv import load_dotenv

    _root = Path(__file__).resolve().parent.parent
    load_dotenv(_root / ".env")
    load_dotenv(_root / ".env.local", override=True)
except ImportError:
    pass

import httpx
from analyze_full import run_analyze_full
from batch_watch import rows_to_csv, rows_to_pdf_bytes, run_batch_watch
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from agents.catalog import POST_URL_AGENT_ORDER, SOURCE_TEXT_AGENT_ORDER
from agents.pipeline import merge_devil_advocate_into_details
from llm_analyzer import generate_clip_devil_advocate
from pydantic import BaseModel, Field

from post_extractor import fetch_and_extract_caption
from source_analyzer import analyze_source

app = FastAPI(
    title="TrustLens Source Credibility",
    description=(
        "Heuristics + Groq LLM ; pipeline multimodal /analyze-full orchestré par des agents "
        "(voir package agents/ et README)."
    ),
    version="0.6.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class AnalyzeSourceRequest(BaseModel):
    text: str = Field(..., min_length=0, description="Post, caption, or article snippet")
    url: str | None = Field(None, description="Optional source URL")


class AnalyzeSourceResponse(BaseModel):
    source_trust: str
    risk_score: float
    confidence_level: str
    details: dict
    explanation: str
    pipeline_agents: list[str] = Field(
        default_factory=lambda: list(SOURCE_TEXT_AGENT_ORDER),
        description="Agents exécutés (texte + URL, sans image CLIP)",
    )
    pipeline_order: list[str] = Field(
        default_factory=lambda: list(SOURCE_TEXT_AGENT_ORDER),
        description="Ordre canonique de cette route",
    )


class AnalyzePostUrlRequest(BaseModel):
    url: str = Field(..., min_length=6, description="Lien du post ou de l’article (https://…)")


class ExtractionInfo(BaseModel):
    post_url: str
    caption_extracted: str
    title: str | None = None
    snippet_source: str
    note: str | None = None


class AnalyzePostUrlResponse(BaseModel):
    source_trust: str
    risk_score: float
    confidence_level: str
    details: dict
    explanation: str
    extraction: ExtractionInfo
    pipeline_agents: list[str] = Field(
        default_factory=lambda: list(POST_URL_AGENT_ORDER),
        description="Extraction lien puis agents texte (pas TrustLens / fusion)",
    )
    pipeline_order: list[str] = Field(
        default_factory=lambda: list(POST_URL_AGENT_ORDER),
        description="Ordre canonique de cette route",
    )


class BatchWatchRequest(BaseModel):
    urls_text: str | None = Field(None, description="Une URL par ligne (http/https)")
    rss_url: str | None = Field(None, description="URL d’un flux RSS ou Atom")
    max_items: int = Field(20, ge=1, le=40, description="Plafond d’URLs traitées")
    include_pdf: bool = Field(False, description="Inclure le PDF encodé en base64 dans la réponse JSON")


class ClipDevilAdvocateRequest(BaseModel):
    status: str = Field(..., description="Statut TrustLens (Consistent, Misleading, …)")
    context_score: float = Field(..., description="Score brut renvoyé par TrustLens")
    caption: str = Field("", description="Légende analysée")
    used_ocr: bool = Field(False, description="Fusion OCR activée côté TrustLens")


def _details_with_devil(
    details: dict,
    verdict: str,
    risk: float,
    text: str,
    url: str | None,
    explanation: str,
) -> dict:
    """Enchaîne l’analyse source avec l’agent avocat du diable (voir agents.catalog.SOURCE_TEXT_AGENT_ORDER)."""
    return merge_devil_advocate_into_details(details, verdict, risk, text, url, explanation)


@app.get("/", response_class=HTMLResponse, include_in_schema=False)
def root():
    """Évite un 404 JSON sur / si on ouvre ce port dans le navigateur par erreur."""
    return """<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Source Credibility API</title></head>
<body style="font-family:system-ui,sans-serif;padding:1.75rem;max-width:34rem;line-height:1.5;color:#111">
<h1 style="font-size:1.1rem">API crédibilité source (FastAPI, port 8090)</h1>
<p>Ce service expose des routes <code>POST</code> pour l’analyse ; ce n’est <strong>pas</strong> l’interface Verifyk.</p>
<p><strong>Interface web</strong> : lance <code>npm run dev</code> et ouvre l’URL Vite (souvent <a href="http://localhost:5173">http://localhost:5173</a>). Le front appelle cette API via le proxy <code>/source-cred</code>.</p>
<p>Liens utiles : <a href="/health">GET /health</a> · <a href="/docs">Swagger /docs</a></p>
</body></html>"""


@app.get("/health")
def health():
    return {
        "ok": True,
        "service": "source-credibility",
        "groq_configured": bool(os.environ.get("GROQ_API_KEY", "").strip()),
        "trustlens_internal_url": os.environ.get("TRUSTLENS_INTERNAL_URL", "http://127.0.0.1:8000"),
    }


@app.post("/clip-devil-advocate")
def post_clip_devil_advocate(body: ClipDevilAdvocateRequest):
    """Une phrase Groq sur les limites de CLIP (Partie 2 — démo jury)."""
    return generate_clip_devil_advocate(
        body.status,
        body.context_score,
        body.caption,
        body.used_ocr,
    )


@app.post("/analyze-source", response_model=AnalyzeSourceResponse)
def post_analyze_source(body: AnalyzeSourceRequest):
    report = analyze_source(text=body.text, url=body.url)
    details = _details_with_devil(
        report.details,
        report.source_trust,
        report.risk_score,
        body.text,
        body.url,
        report.explanation,
    )
    return AnalyzeSourceResponse(
        source_trust=report.source_trust,
        risk_score=report.risk_score,
        confidence_level=report.confidence_level,
        details=details,
        explanation=report.explanation,
    )


@app.post("/analyze-post-url", response_model=AnalyzePostUrlResponse)
def post_analyze_post_url(body: AnalyzePostUrlRequest):
    try:
        ext = fetch_and_extract_caption(body.url)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e

    report = analyze_source(text=ext.caption, url=ext.post_url)
    details = _details_with_devil(
        report.details,
        report.source_trust,
        report.risk_score,
        ext.caption,
        ext.post_url,
        report.explanation,
    )
    return AnalyzePostUrlResponse(
        source_trust=report.source_trust,
        risk_score=report.risk_score,
        confidence_level=report.confidence_level,
        details=details,
        explanation=report.explanation,
        extraction=ExtractionInfo(
            post_url=ext.post_url,
            caption_extracted=ext.caption,
            title=ext.title or None,
            snippet_source=ext.snippet_source,
            note=ext.note,
        ),
        pipeline_agents=list(POST_URL_AGENT_ORDER),
        pipeline_order=list(POST_URL_AGENT_ORDER),
    )


@app.post("/analyze-full")
async def analyze_full_endpoint(
    image: UploadFile = File(..., description="Image à comparer à la légende (CLIP TrustLens)"),
    caption: str = Form(..., description="Légende / affirmation à vérifier"),
    url: str | None = Form(None, description="URL source optionnelle (crédibilité)"),
):
    """
    Pipeline agents : TrustLens (CLIP) → crédibilité source → avocat du diable → fusion → narrateur (Groq).
    Réponse JSON inclut `pipeline_agents` et `pipeline_order`. TrustLens : TRUSTLENS_INTERNAL_URL (défaut :8000).
    """
    raw = await image.read()
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Image trop volumineuse (max 25 Mo).")
    if not (caption or "").strip():
        raise HTTPException(status_code=422, detail="Caption / légende vide.")

    u = url.strip() if url else None
    return await run_analyze_full(
        raw,
        image.filename or "upload.jpg",
        image.content_type,
        caption.strip(),
        u,
    )


@app.post("/batch-watch")
def post_batch_watch(body: BatchWatchRequest):
    """
    Liste d’URLs et/ou flux RSS → extraction OG + score par ligne + CSV (et PDF optionnel base64).
    """
    try:
        rows, ts = run_batch_watch(body.urls_text, body.rss_url, body.max_items)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except httpx.RequestError as e:
        err_l = str(e).lower()
        if (
            "getaddrinfo" in err_l
            or "11001" in str(e)
            or "name or service not known" in err_l
            or "failed to resolve" in err_l
        ):
            raise HTTPException(
                status_code=502,
                detail=(
                    "DNS / réseau : la machine qui exécute l’API Python (uvicorn) n’a pas pu joindre le serveur "
                    "(souvent pas d’Internet, pare-feu, ou nom de domaine introuvable). "
                    "Essaie sans flux RSS : bouton « Remplir démo (URLs seulement) » dans l’UI, ou vérifie la connexion."
                ),
            ) from e
        raise HTTPException(status_code=502, detail=f"Réseau ou flux : {e!s}") from e

    out: dict = {
        "generated_at": ts,
        "rows": rows,
        "csv": rows_to_csv(rows, ts),
    }
    if body.include_pdf:
        try:
            pdf_bytes = rows_to_pdf_bytes(rows, ts)
            out["pdf_base64"] = base64.b64encode(pdf_bytes).decode("ascii")
        except Exception as e:
            out["pdf_error"] = str(e)[:300]
    return out
