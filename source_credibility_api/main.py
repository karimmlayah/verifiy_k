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
from llm_analyzer import generate_clip_devil_advocate, generate_devil_advocate
from pydantic import BaseModel, Field

from post_extractor import fetch_and_extract_caption
from source_analyzer import analyze_source

app = FastAPI(
    title="TrustLens Source Credibility",
    description="Heuristics + Groq LLM + optional full pipeline with TrustLens CLIP.",
    version="0.5.0",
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
    da = generate_devil_advocate(verdict, risk, text, url, explanation)
    out = dict(details)
    out["devil_advocate"] = da
    return out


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
    )


@app.post("/analyze-full")
async def analyze_full_endpoint(
    image: UploadFile = File(..., description="Image à comparer à la légende (CLIP TrustLens)"),
    caption: str = Form(..., description="Légende / affirmation à vérifier"),
    url: str | None = Form(None, description="URL source optionnelle (crédibilité)"),
):
    """
    Pipeline: TrustLens analyze-context → source (Groq + heuristiques) → fusion → explication Groq.
    Nécessite trustlens-api sur TRUSTLENS_INTERNAL_URL (défaut http://127.0.0.1:8000).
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
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"Flux ou réseau : {e!s}") from e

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
