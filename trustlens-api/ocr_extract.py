"""
OCR for TrustLens: prefer **API Ninjas** Image-to-Text when ``API_NINJAS_KEY`` is set,
else **Tesseract** (local) if installed.

API Ninjas: POST https://api.api-ninjas.com/v1/imagetotext — header ``X-Api-Key``.
Free tier: ~200 KB per image; we downscale/compress JPEG to stay under the limit.

Tesseract: ``pip install pytesseract`` + binary; ``TRUSTLENS_TESSERACT_CMD`` on Windows if needed.
"""

from __future__ import annotations

import io
import json
import logging
import os
import shutil
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from PIL import Image

logger = logging.getLogger(__name__)

_tesseract_logged = False
_api_ninjas_logged = False

# Last source used for a single analyze pass (for score_components / debugging).
_last_ocr_source: str = "none"

API_NINJAS_IMAGETOTEXT_URL = "https://api.api-ninjas.com/v1/imagetotext"

# Stay under free-tier 200 KB; premium can raise via env.
_DEFAULT_MAX_UPLOAD_BYTES = 190_000


def _api_ninjas_key() -> str:
    for key in ("API_NINJAS_KEY", "TRUSTLENS_API_NINJAS_KEY"):
        v = (os.environ.get(key) or "").strip()
        if v:
            return v
    return ""


def api_ninjas_configured() -> bool:
    return bool(_api_ninjas_key())


def resolve_tesseract_executable() -> str | None:
    """Return path to tesseract binary, or None if not found."""
    for key in ("TRUSTLENS_TESSERACT_CMD", "TESSERACT_CMD"):
        p = (os.environ.get(key) or "").strip().strip('"')
        if p and os.path.isfile(p):
            return p

    which = shutil.which("tesseract")
    if which:
        return which

    if os.name == "nt":
        program_files = os.environ.get("ProgramFiles", r"C:\Program Files")
        program_files_x86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
        candidates = [
            os.path.join(program_files, "Tesseract-OCR", "tesseract.exe"),
            os.path.join(program_files_x86, "Tesseract-OCR", "tesseract.exe"),
        ]
        for c in candidates:
            if os.path.isfile(c):
                return c

    return None


def tesseract_available() -> bool:
    """True if we can run local OCR (pytesseract import + tesseract binary)."""
    try:
        import pytesseract  # noqa: F401
    except ImportError:
        return False
    return resolve_tesseract_executable() is not None


def ocr_available() -> bool:
    """True if at least one OCR backend is usable (API Ninjas key or Tesseract)."""
    return api_ninjas_configured() or tesseract_available()


def ocr_primary_provider() -> str | None:
    """Preferred backend name for health/UI: api_ninjas | tesseract | None."""
    if api_ninjas_configured():
        return "api_ninjas"
    if tesseract_available():
        return "tesseract"
    return None


def last_ocr_source() -> str:
    """Source used in the last ``extract_ocr_text`` call: api_ninjas | tesseract | none."""
    return _last_ocr_source


def _max_upload_bytes() -> int:
    raw = (os.environ.get("TRUSTLENS_API_NINJAS_MAX_BYTES") or "").strip()
    if raw.isdigit():
        return max(10_000, min(int(raw), 5_000_000))
    return _DEFAULT_MAX_UPLOAD_BYTES


def _image_bytes_for_ninjas(image: "Image.Image") -> tuple[bytes, str]:
    """Return (jpeg_bytes, content_type) under size limit."""
    from PIL import Image as PILImage

    img = image.convert("RGB") if image.mode != "RGB" else image.copy()
    max_b = _max_upload_bytes()

    for scale in (1.0, 0.75, 0.55, 0.4, 0.3, 0.22):
        w, h = img.size
        if scale < 1.0:
            im = img.resize((max(1, int(w * scale)), max(1, int(h * scale))), PILImage.Resampling.LANCZOS)
        else:
            im = img
        for quality in (88, 82, 75, 68, 58, 48, 38):
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=quality, optimize=True)
            data = buf.getvalue()
            if len(data) <= max_b:
                return data, "image/jpeg"
    buf = io.BytesIO()
    img.resize((max(1, int(img.width * 0.15)), max(1, int(img.height * 0.15))), PILImage.Resampling.LANCZOS).save(
        buf, format="JPEG", quality=35, optimize=True
    )
    return buf.getvalue(), "image/jpeg"


def _parse_ninjas_response(payload: Any) -> str:
    """API returns a JSON list of {text, bounding_box:{x1,y1,x2,y2}}."""
    if not payload:
        return ""
    if isinstance(payload, str):
        return payload.strip()
    if isinstance(payload, dict):
        t = payload.get("text")
        if isinstance(t, str):
            return t.strip()
        if isinstance(t, list):
            return " ".join(str(x) for x in t if x).strip()
        return ""
    if not isinstance(payload, list):
        return ""

    items: list[tuple[tuple[int, int], str]] = []
    for row in payload:
        if not isinstance(row, dict):
            continue
        txt = row.get("text")
        if not isinstance(txt, str) or not txt.strip():
            continue
        bb = row.get("bounding_box") or {}
        y1 = int(bb.get("y1", 0)) if isinstance(bb.get("y1"), (int, float)) else 0
        x1 = int(bb.get("x1", 0)) if isinstance(bb.get("x1"), (int, float)) else 0
        items.append(((y1, x1), txt.strip()))
    if not items:
        return ""
    items.sort(key=lambda x: x[0])
    return " ".join(t for _, t in items)


def _extract_via_api_ninjas(image: "Image.Image", api_key: str) -> str:
    import httpx

    jpeg_bytes, _ = _image_bytes_for_ninjas(image)
    if len(jpeg_bytes) > 5_500_000:
        logger.warning("OCR image still large (%s bytes); API may reject.", len(jpeg_bytes))

    try:
        r = httpx.post(
            API_NINJAS_IMAGETOTEXT_URL,
            headers={"X-Api-Key": api_key},
            files={"image": ("trustlens.jpg", jpeg_bytes, "image/jpeg")},
            timeout=httpx.Timeout(60.0, connect=15.0),
        )
        r.raise_for_status()
    except httpx.HTTPStatusError as e:
        logger.warning("API Ninjas OCR HTTP %s: %s", e.response.status_code, e.response.text[:500])
        return ""
    except httpx.RequestError as e:
        logger.warning("API Ninjas OCR request failed: %s", e)
        return ""

    try:
        data = r.json()
    except json.JSONDecodeError:
        logger.warning("API Ninjas OCR: non-JSON body: %s", r.text[:300])
        return ""

    return _parse_ninjas_response(data)


def _extract_tesseract(image: "Image.Image") -> str:
    global _tesseract_logged

    try:
        import pytesseract
    except ImportError:
        if not _tesseract_logged:
            logger.info("OCR fallback skipped: install pytesseract (pip install pytesseract).")
            _tesseract_logged = True
        return ""

    cmd = resolve_tesseract_executable()
    if not cmd:
        if not _tesseract_logged:
            logger.info(
                "OCR fallback skipped: Tesseract not found. Set TRUSTLENS_TESSERACT_CMD or install Tesseract."
            )
            _tesseract_logged = True
        return ""

    pytesseract.pytesseract.tesseract_cmd = cmd

    try:
        text = pytesseract.image_to_string(image, lang="eng+fra") or ""
    except Exception as e1:
        logger.debug("OCR eng+fra failed (%s); retrying eng only.", e1)
        try:
            text = pytesseract.image_to_string(image, lang="eng") or ""
        except Exception as e2:
            logger.debug("OCR failed (%s); continuing without local OCR.", e2)
            return ""

    if not _tesseract_logged:
        logger.info("OCR fallback enabled (Tesseract: %s).", cmd)
        _tesseract_logged = True

    return text.strip()


def extract_ocr_text(image: "Image.Image") -> str:
    """
    Extract text: **API Ninjas** first if key is set, else **Tesseract**.
    Sets ``last_ocr_source()`` to ``api_ninjas``, ``tesseract``, or ``none``.
    """
    global _last_ocr_source, _api_ninjas_logged

    _last_ocr_source = "none"

    key = _api_ninjas_key()
    if key:
        text = _extract_via_api_ninjas(image, key)
        if text.strip():
            _last_ocr_source = "api_ninjas"
            if not _api_ninjas_logged:
                logger.info("OCR primary: API Ninjas Image-to-Text.")
                _api_ninjas_logged = True
            return text.strip()
        if not _api_ninjas_logged:
            logger.info("API Ninjas OCR returned no text; trying Tesseract if available.")
            _api_ninjas_logged = True

    text = _extract_tesseract(image)
    if text.strip():
        _last_ocr_source = "tesseract"
    return text.strip()
