"""
TrustLens AI — FastAPI backend: image + caption contextual consistency via CLIP.

Run:
  pip install -r requirements.txt
  uvicorn main:app --reload --host 0.0.0.0 --port 8000
"""

from __future__ import annotations

import logging
import os
from pathlib import Path

import httpx

# Charge la racine du repo (minacraft/.env) pour TRUSTLENS_TESSERACT_CMD, TRUSTLENS_PORT, etc.
try:
    from dotenv import load_dotenv

    _repo_root = Path(__file__).resolve().parent.parent
    load_dotenv(_repo_root / ".env")
    load_dotenv(_repo_root / ".env.local", override=True)
except ImportError:
    pass

# Réduit les logs TensorFlow si une dépendance les charge avant clip_utils.
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

import clip_utils
import link_extract

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(
    title="TrustLens AI",
    description="Multimodal image–caption consistency: CLIP + OCR fusion for document-like images.",
    version="0.3.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/", response_class=HTMLResponse, include_in_schema=False)
def root() -> str:
    return """<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>TrustLens API</title></head>
<body style="font-family:system-ui,sans-serif;padding:1.75rem;max-width:34rem;line-height:1.5;color:#111">
<h1 style="font-size:1.1rem">API TrustLens (FastAPI, port 8000)</h1>
<p>Service CLIP pour la cohérence image–légende ; ce n’est <strong>pas</strong> l’interface Verifyk.</p>
<p><strong>Interface web</strong> : <code>npm run dev</code> puis <a href="http://localhost:5173">http://localhost:5173</a> (proxy <code>/trustlens</code>).</p>
<p>Liens : <a href="/health">GET /health</a> · <a href="/docs">/docs</a></p>
</body></html>"""


@app.on_event("startup")
def startup_event() -> None:
    clip_utils.load_clip_model()


@app.get("/health")
def health() -> dict:
    import ocr_extract

    return {
        "ok": True,
        "service": "trustlens-api",
        "clip_model_id": clip_utils.MODEL_ID,
        "ocr_available": ocr_extract.ocr_available(),
        "ocr_provider": ocr_extract.ocr_primary_provider(),
    }


class AnalyzeUrlBody(BaseModel):
    url: str = Field(..., min_length=8, max_length=2048, description="Public https link to a post or article")


def _finalize_response(result: dict, extracted: dict | None = None) -> dict:
    out = dict(result)
    if extracted is not None:
        out["extracted"] = extracted
    return out


@app.post("/analyze-url")
async def analyze_url(body: AnalyzeUrlBody) -> dict:
    """
    Fetch URL (Open Graph / etc.), extract preview image + text, then CLIP analyze_context.
    """
    try:
        raw_image, caption, extracted = await link_extract.extract_post_from_url(body.url)
    except httpx.HTTPStatusError as e:
        logger.warning("URL fetch HTTP error: %s", e)
        raise HTTPException(
            status_code=502,
            detail=f"Could not fetch URL (HTTP {e.response.status_code}). The site may block automated access.",
        ) from e
    except httpx.RequestError as e:
        logger.warning("URL fetch error: %s", e)
        raise HTTPException(status_code=502, detail=f"Network error while fetching URL: {e!s}") from e
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except Exception as e:
        logger.exception("extract/analyze-url failed")
        raise HTTPException(status_code=500, detail=f"Extraction error: {e!s}") from e

    try:
        result = clip_utils.analyze_image_bytes(raw_image, caption)
    except Exception as e:
        logger.exception("CLIP inference failed (analyze-url)")
        raise HTTPException(status_code=500, detail=f"Inference error: {e!s}") from e

    return _finalize_response(result, extracted=extracted)


@app.post("/analyze-context")
async def analyze_context_endpoint(
    image: UploadFile = File(..., description="Image file (JPEG, PNG, WebP, …)"),
    caption: str = Form(..., description="Claim or caption to verify against the image"),
) -> dict:
    """
    Multimodal image–caption score (CLIP; OCR fusion on document-like images).

    ``context_score``: CLIP cosine in [-1, 1] when not using OCR fusion; fused score in [0, 1] when fusion applies
    (see ``score_components.used_ocr_fusion``).
    """
    if not caption or not caption.strip():
        raise HTTPException(status_code=400, detail="caption must be a non-empty string")

    raw = await image.read()
    if not raw:
        raise HTTPException(status_code=400, detail="empty image upload")

    try:
        result = clip_utils.analyze_image_bytes(raw, caption.strip())
    except Exception as e:
        logger.exception("CLIP inference failed")
        raise HTTPException(status_code=500, detail=f"Inference error: {e!s}") from e

    return _finalize_response(result)
