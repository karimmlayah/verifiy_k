"""
Fetch a public post/article URL and extract preview image + text (Open Graph / Twitter cards).

Instagram / Facebook often omit og:image for generic browsers but expose it to Meta crawlers
(facebookexternalhit). We also scrape embedded JSON (display_url) and JSON-LD as fallbacks.
"""

from __future__ import annotations

import json
import logging
import re
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

logger = logging.getLogger(__name__)

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 TrustLens/0.1"
)

# Meta’s link-preview crawler — often returns og:image for Instagram / Facebook when Chrome does not.
UA_FACEBOOK_EXTERNAL_HIT = (
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"
)
UA_FACEBOT = "Facebot/1.0"

# Mobile-ish UA occasionally gets richer IG shells (best-effort).
UA_INSTAGRAM_ANDROID = (
    "Mozilla/5.0 (Linux; Android 13; SM-S901B) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36 Instagram 312.0.0.32.123 Android"
)

# Order: try normal browser first, then crawlers that trigger OG for Meta properties.
PAGE_FETCH_USER_AGENTS: list[str] = [
    USER_AGENT,
    UA_FACEBOOK_EXTERNAL_HIT,
    UA_FACEBOT,
    UA_INSTAGRAM_ANDROID,
]

MAX_PAGE_BYTES = 2 * 1024 * 1024
MAX_IMAGE_BYTES = 12 * 1024 * 1024
REQUEST_TIMEOUT = httpx.Timeout(25.0, connect=12.0)


def _is_http_url(url: str) -> bool:
    try:
        p = urlparse(url.strip())
    except Exception:
        return False
    return p.scheme in ("http", "https") and bool(p.netloc)


def _meta_content(soup: BeautifulSoup, *, prop: str | None = None, name: str | None = None) -> str | None:
    tag = None
    if prop:
        tag = soup.find("meta", property=prop)
    if tag is None and name:
        tag = soup.find("meta", attrs={"name": name})
    if tag is None:
        return None
    v = (tag.get("content") or "").strip()
    return v or None


def _squash_ws(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


def _unescape_quoted_json_url(fragment: str) -> str:
    return fragment.replace("\\/", "/").replace("\\u0026", "&")


def _unescape_simple_json_str(s: str) -> str:
    return (
        s.replace("\\n", "\n")
        .replace("\\r", "")
        .replace('\\"', '"')
        .replace("\\\\", "\\")
    )


# Embedded in Instagram HTML (GraphQL-ish JSON blobs).
_RE_DISPLAY_URL = re.compile(r'"display_url"\s*:\s*"([^"]+)"')
_RE_THUMBNAIL_SRC = re.compile(r'"thumbnail_src"\s*:\s*"([^"]+)"')
_RE_ACCESSIBILITY_CAPTION = re.compile(r'"accessibility_caption"\s*:\s*"((?:[^"\\]|\\.)*)"')
_RE_EDGE_CAPTION_TEXT = re.compile(
    r'"edge_media_to_caption"\s*:\s*\{\s*"edges"\s*:\s*\[\s*\{\s*"node"\s*:\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"\s*\}'
)


def extract_instagram_embedded(html: str, final_url: str) -> tuple[str | None, str]:
    """
    Fallback when og:image is missing: JSON keys often still present in page source.
    """
    host = urlparse(final_url).netloc.lower()
    is_ig_host = "instagram.com" in host or host.endswith(".instagram.com") or "instagr.am" in host
    if not is_ig_host and "shortcode_media" not in html and "cdninstagram.com" not in html:
        return None, ""

    image: str | None = None
    for pattern in (_RE_DISPLAY_URL, _RE_THUMBNAIL_SRC):
        m = pattern.search(html)
        if m:
            raw = _unescape_quoted_json_url(m.group(1))
            if raw.startswith("http"):
                image = raw
                break

    caption = ""
    m = _RE_ACCESSIBILITY_CAPTION.search(html)
    if m:
        caption = _squash_ws(_unescape_simple_json_str(m.group(1)))
    if not caption:
        m = _RE_EDGE_CAPTION_TEXT.search(html)
        if m:
            caption = _squash_ws(_unescape_simple_json_str(m.group(1)))

    return image, caption


def _json_ld_extract_image_and_text(html: str, base_url: str) -> tuple[str | None, str]:
    soup = BeautifulSoup(html, "html.parser")
    best_img: str | None = None
    texts: list[str] = []

    for script in soup.find_all("script", type=True):
        t = (script.get("type") or "").lower()
        if "ld+json" not in t:
            continue
        raw = script.string or script.get_text() or ""
        if not raw.strip():
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue

        def walk(obj: object) -> None:
            nonlocal best_img
            if isinstance(obj, dict):
                typ = obj.get("@type")
                if typ == "ImageObject" and isinstance(obj.get("url"), str):
                    u = obj["url"]
                    if u.startswith("http"):
                        best_img = best_img or u
                for k in ("headline", "description", "caption", "name"):
                    v = obj.get(k)
                    if isinstance(v, str) and len(v.strip()) > 3 and v.strip() not in texts:
                        texts.append(v.strip())
                img = obj.get("image")
                if isinstance(img, str) and img.startswith("http"):
                    best_img = best_img or img
                elif isinstance(img, dict) and isinstance(img.get("url"), str):
                    u = img["url"]
                    if isinstance(u, str) and u.startswith("http"):
                        best_img = best_img or u
                elif isinstance(img, list) and img:
                    first = img[0]
                    if isinstance(first, str) and first.startswith("http"):
                        best_img = best_img or first
                    elif isinstance(first, dict) and isinstance(first.get("url"), str):
                        u = first["url"]
                        if u.startswith("http"):
                            best_img = best_img or u
                for v in obj.values():
                    walk(v)
            elif isinstance(obj, list):
                for x in obj:
                    walk(x)

        walk(data)

    if best_img:
        best_img = urljoin(base_url, best_img)
    extra = _squash_ws(" \n".join(texts)) if texts else ""
    return best_img, extra


def parse_link_preview(html: str, final_url: str) -> tuple[str | None, str]:
    """
    Returns (absolute_image_url_or_none, caption_text_for_clip).

    Caption is built from og:title, og:description, twitter:*, meta description.
    """
    soup = BeautifulSoup(html, "html.parser")

    og_image = _meta_content(soup, prop="og:image:secure_url") or _meta_content(soup, prop="og:image:url")
    if not og_image:
        og_image = _meta_content(soup, prop="og:image")
    if not og_image:
        og_image = _meta_content(soup, name="twitter:image") or _meta_content(soup, name="twitter:image:src")

    if og_image:
        og_image = urljoin(final_url, og_image.strip())

    parts: list[str] = []
    for key in (
        ("og:title", "property", "og:title"),
        ("twitter:title", "name", "twitter:title"),
        ("og:description", "property", "og:description"),
        ("twitter:description", "name", "twitter:description"),
    ):
        if key[1] == "property":
            t = _meta_content(soup, prop=key[2])
        else:
            t = _meta_content(soup, name=key[2])
        if t and t not in parts:
            parts.append(t)

    desc = _meta_content(soup, name="description")
    if desc and desc not in parts:
        parts.append(desc)

    if not parts and soup.title and soup.title.string:
        parts.append(soup.title.string.strip())

    caption = _squash_ws(" \n".join(parts))
    return og_image, caption


async def fetch_page(url: str, user_agent: str) -> tuple[str, str]:
    """GET url; return (final_url_after_redirects, html_text)."""
    headers = {
        "User-Agent": user_agent,
        "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,fr;q=0.8",
    }
    async with httpx.AsyncClient(headers=headers, follow_redirects=True, timeout=REQUEST_TIMEOUT) as client:
        async with client.stream("GET", url) as r:
            r.raise_for_status()
            final = str(r.url)
            chunks: list[bytes] = []
            total = 0
            async for chunk in r.aiter_bytes():
                total += len(chunk)
                if total > MAX_PAGE_BYTES:
                    break
                chunks.append(chunk)
    text = b"".join(chunks).decode("utf-8", errors="replace")
    return final, text


async def fetch_image_bytes(image_url: str, referer: str, user_agent: str | None = None) -> bytes:
    ua = user_agent or USER_AGENT
    headers = {
        "User-Agent": ua,
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "Referer": referer,
    }
    async with httpx.AsyncClient(headers=headers, follow_redirects=True, timeout=REQUEST_TIMEOUT) as client:
        async with client.stream("GET", image_url) as r:
            r.raise_for_status()
            ctype = (r.headers.get("content-type") or "").split(";")[0].strip().lower()
            if ctype and not ctype.startswith("image/"):
                logger.warning("Unexpected content-type for image: %s", ctype)
            buf = bytearray()
            async for chunk in r.aiter_bytes():
                buf.extend(chunk)
                if len(buf) > MAX_IMAGE_BYTES:
                    raise ValueError("image exceeds maximum download size")
    return bytes(buf)


async def _fetch_image_with_fallback(
    image_url: str, referer: str, preferred_user_agent: str
) -> bytes:
    try:
        return await fetch_image_bytes(image_url, referer, user_agent=preferred_user_agent)
    except httpx.HTTPStatusError as e:
        if e.response.status_code in (403, 401) and preferred_user_agent != UA_FACEBOOK_EXTERNAL_HIT:
            logger.info("Image fetch retry with facebookexternalhit UA (was HTTP %s)", e.response.status_code)
            return await fetch_image_bytes(image_url, referer, user_agent=UA_FACEBOOK_EXTERNAL_HIT)
        raise


async def extract_post_from_url(url: str) -> tuple[bytes, str, dict]:
    """
    Download page (try several User-Agents), parse preview, download image.

    Returns (image_bytes, caption_for_clip, extracted_meta_dict).
    """
    raw_url = url.strip()
    if not raw_url or not _is_http_url(raw_url):
        raise ValueError("URL must start with http:// or https://")

    last_error: Exception | None = None
    final_url = ""
    html = ""
    image_url: str | None = None
    caption = ""
    used_ua = USER_AGENT

    for ua in PAGE_FETCH_USER_AGENTS:
        try:
            final_url, html = await fetch_page(raw_url, user_agent=ua)
            used_ua = ua
        except httpx.HTTPStatusError as e:
            last_error = e
            logger.debug("fetch_page HTTP %s with UA snippet: %s", e.response.status_code, ua[:40])
            continue
        except httpx.RequestError as e:
            last_error = e
            continue

        image_url, caption = parse_link_preview(html, final_url)

        if not image_url:
            ig_img, ig_cap = extract_instagram_embedded(html, final_url)
            if ig_img:
                image_url = ig_img
            if ig_cap and (not caption or len(ig_cap) > len(caption)):
                caption = ig_cap

        if not image_url:
            ld_img, ld_text = _json_ld_extract_image_and_text(html, final_url)
            if ld_img:
                image_url = ld_img
            if ld_text and (not caption or len(ld_text) > len(caption)):
                caption = ld_text if not caption else _squash_ws(f"{caption} \n{ld_text}")

        if image_url:
            break

    if not final_url or not html:
        if last_error:
            raise last_error
        raise ValueError("Could not download the page (unknown error).")

    if not image_url:
        raise ValueError(
            "Aucune image d’aperçu trouvée (Open Graph, Twitter, JSON embarqué Instagram, JSON-LD). "
            "Instagram peut encore bloquer certains posts ou exiger une connexion — essaie le téléversement manuel "
            "ou un lien « partager » / capture d’écran."
        )

    if not caption:
        soup = BeautifulSoup(html, "html.parser")
        if soup.title and soup.title.string:
            caption = _squash_ws(soup.title.string.strip())
    if not caption:
        raise ValueError(
            "Image trouvée mais pas de texte (titre / description / légende). "
            "Colle le texte du post à la main ou utilise le mode image + légende."
        )

    raw_image = await _fetch_image_with_fallback(
        image_url, referer=final_url, preferred_user_agent=used_ua
    )

    if not raw_image:
        raise ValueError("Downloaded image is empty")

    meta = {
        "source_url": raw_url,
        "resolved_url": final_url,
        "image_url": image_url,
        "title_snippet": caption[:200] + ("…" if len(caption) > 200 else ""),
        "caption_used": caption,
    }
    return raw_image, caption, meta
