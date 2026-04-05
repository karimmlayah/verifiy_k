"""
Veille batch : liste d’URLs ou flux RSS → extraction + scoring → CSV / PDF.
"""

from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

import httpx

from post_extractor import fetch_and_extract_caption
from source_analyzer import analyze_source

MAX_URLS_HARD = 40
FETCH_TIMEOUT_SEC = 25
RSS_MAX_BYTES = 2_000_000


def _normalize_line_urls(block: str) -> list[str]:
    out: list[str] = []
    for line in (block or "").splitlines():
        u = line.strip()
        if not u or u.startswith("#"):
            continue
        if "://" not in u and "." in u:
            u = "https://" + u
        if urlparse(u).scheme in ("http", "https"):
            out.append(u)
    seen: set[str] = set()
    deduped: list[str] = []
    for u in out:
        if u not in seen:
            seen.add(u)
            deduped.append(u)
    return deduped


def _fetch_rss_links(rss_url: str, max_items: int) -> list[str]:
    try:
        import feedparser
    except ImportError as e:
        raise ValueError(
            "Pour lire un flux RSS/Atom, installe feedparser : pip install feedparser"
        ) from e

    rss_url = (rss_url or "").strip()
    if not rss_url:
        return []
    if "://" not in rss_url:
        rss_url = "https://" + rss_url
    with httpx.Client(timeout=FETCH_TIMEOUT_SEC, follow_redirects=True) as client:
        r = client.get(
            rss_url,
            headers={
                "User-Agent": (
                    "Mozilla/5.0 (compatible; TrustLensBatch/1.0; +https://example.local) "
                    "AppleWebKit/537.36"
                ),
                "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
            },
        )
        r.raise_for_status()
        if len(r.content) > RSS_MAX_BYTES:
            raise ValueError("Flux RSS trop volumineux (max ~2 Mo).")
        raw = r.content

    parsed = feedparser.parse(raw)
    if getattr(parsed, "bozo", False) and not parsed.entries:
        raise ValueError("Flux RSS/Atom illisible ou vide.")

    urls: list[str] = []
    for e in parsed.entries[: max_items * 2]:
        link = (e.get("link") or "").strip()
        if not link:
            links = e.get("links") or []
            for L in links:
                href = (L.get("href") or "").strip()
                rel = (L.get("rel") or "").lower()
                if href and rel in ("alternate", "self", ""):
                    link = href
                    break
        if link and urlparse(link).scheme in ("http", "https"):
            urls.append(link)
        if len(urls) >= max_items:
            break
    return urls


def analyze_url_row(url: str) -> dict[str, Any]:
    """Une ligne : extraction + analyze_source ; erreurs capturées dans la ligne."""
    u = url.strip()
    try:
        ext = fetch_and_extract_caption(u)
        rep = analyze_source(text=ext.caption, url=ext.post_url)
        return {
            "url": ext.post_url,
            "source_trust": rep.source_trust,
            "risk_score": rep.risk_score,
            "confidence_level": rep.confidence_level,
            "snippet_source": ext.snippet_source,
            "caption_preview": (ext.caption or "")[:500],
            "explanation_short": (rep.explanation or "")[:400],
            "error": None,
        }
    except ValueError as e:
        return {
            "url": u,
            "source_trust": "—",
            "risk_score": None,
            "confidence_level": "—",
            "snippet_source": "—",
            "caption_preview": "",
            "explanation_short": str(e)[:400],
            "error": str(e),
        }
    except Exception as e:
        return {
            "url": u,
            "source_trust": "—",
            "risk_score": None,
            "confidence_level": "—",
            "snippet_source": "—",
            "caption_preview": "",
            "explanation_short": str(e)[:400],
            "error": str(e),
        }


def run_batch_watch(
    urls_text: str | None,
    rss_url: str | None,
    max_items: int,
) -> tuple[list[dict[str, Any]], str]:
    """
    Retourne (rows, generated_at_iso_utc).
    RSS + liste manuelle : fusion et déduplication, plafonné à max_items.
    """
    n = max(1, min(max_items, MAX_URLS_HARD))
    collected: list[str] = []
    if rss_url and rss_url.strip():
        collected.extend(_fetch_rss_links(rss_url.strip(), n))
    if urls_text and urls_text.strip():
        collected.extend(_normalize_line_urls(urls_text))

    seen: set[str] = set()
    urls: list[str] = []
    for u in collected:
        if u not in seen:
            seen.add(u)
            urls.append(u)
        if len(urls) >= n:
            break

    if not urls:
        raise ValueError(
            "Aucune URL : colle une liste (une par ligne) et/ou renseigne une URL de flux RSS/Atom valide."
        )

    rows = [analyze_url_row(u) for u in urls]
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return rows, ts


def rows_to_csv(rows: list[dict[str, Any]], generated_at: str) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["trustlens_batch", generated_at])
    w.writerow(
        [
            "url",
            "source_trust",
            "risk_score",
            "confidence_level",
            "snippet_source",
            "caption_preview",
            "explanation_short",
            "error",
        ]
    )
    for r in rows:
        w.writerow(
            [
                r.get("url", ""),
                r.get("source_trust", ""),
                r.get("risk_score") if r.get("risk_score") is not None else "",
                r.get("confidence_level", ""),
                r.get("snippet_source", ""),
                r.get("caption_preview", ""),
                r.get("explanation_short", ""),
                r.get("error") or "",
            ]
        )
    return buf.getvalue()


def rows_to_pdf_bytes(rows: list[dict[str, Any]], generated_at: str) -> bytes:
    from fpdf import FPDF

    def _safe(s: str) -> str:
        if not s:
            return ""
        return str(s).encode("latin-1", "replace").decode("latin-1")[:1800]

    def _chunk(s: str, n: int = 72) -> str:
        """Espaces pour permettre le retour à la ligne fpdf2 sur URLs longues."""
        t = _safe(s)
        if len(t) <= n:
            return t
        return " ".join(t[i : i + n] for i in range(0, len(t), n))

    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=14)
    pdf.add_page()
    col_w = pdf.w - pdf.l_margin - pdf.r_margin
    pdf.set_font("Helvetica", "B", 14)
    pdf.multi_cell(col_w, 8, _safe("TrustLens - rapport veille batch"))
    pdf.set_font("Helvetica", size=9)
    pdf.multi_cell(col_w, 5, _safe(f"Genere: {generated_at} - {len(rows)} URL(s)"))
    pdf.ln(2)

    for i, r in enumerate(rows, 1):
        pdf.set_font("Helvetica", "B", 10)
        pdf.multi_cell(col_w, 5, _chunk(f"{i}. {r.get('url', '')}"))
        pdf.set_font("Helvetica", size=9)
        rs = r.get("risk_score")
        rs_s = f"{float(rs):.3f}" if rs is not None else "n/a"
        line = f"Verdict: {r.get('source_trust', '')} | risque: {rs_s} | conf: {r.get('confidence_level', '')}"
        pdf.multi_cell(col_w, 4, _chunk(line, 80))
        pdf.multi_cell(col_w, 4, _chunk(f"Meta: {r.get('snippet_source', '')}", 80))
        prev = (r.get("caption_preview") or "")[:280]
        if prev:
            pdf.multi_cell(col_w, 4, _chunk(prev, 80))
        if r.get("error"):
            pdf.set_text_color(180, 0, 0)
            pdf.multi_cell(col_w, 4, _chunk(f"Erreur: {r.get('error')}", 80))
            pdf.set_text_color(0, 0, 0)
        pdf.ln(2)

    out = pdf.output(dest="S")
    if isinstance(out, bytes):
        return out
    return str(out).encode("latin-1", "replace")
