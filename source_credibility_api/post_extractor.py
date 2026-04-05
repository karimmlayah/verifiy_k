"""
Fetch a public post/article URL and extract caption-like text (OG / Twitter / JSON-LD / meta).
Uses httpx (redirects, gzip) and a browser-like User-Agent — many sites block obvious bots.
"""

from __future__ import annotations

import html
import ipaddress
import json
import re
from dataclasses import dataclass
from urllib.parse import urlparse

import httpx

MAX_RESPONSE_CHARS = 1_500_000
FETCH_TIMEOUT_SEC = 20

# Pas de "Bot" dans l’UA : certains CDN (ex. presse FR) renvoient 404 ou une page vide.
BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    ),
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;q=0.9,"
        "image/avif,image/webp,image/apng,*/*;q=0.8"
    ),
    "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
    "Cache-Control": "no-cache",
    "Upgrade-Insecure-Requests": "1",
}


def _request_headers(target_url: str) -> dict[str, str]:
    """En-têtes navigateur + Referer domaine + Sec-Fetch-* (certains CDN / WAF sont moins agressifs)."""
    h = dict(BROWSER_HEADERS)
    parsed = urlparse(target_url)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        h["Referer"] = f"{parsed.scheme}://{parsed.netloc}/"
    h["Sec-Fetch-Dest"] = "document"
    h["Sec-Fetch-Mode"] = "navigate"
    h["Sec-Fetch-Site"] = "none"
    h["Sec-Fetch-User"] = "?1"
    return h


def _strip(s: str | None) -> str:
    if not s:
        return ""
    return html.unescape(s).replace("\x00", "").strip()


def _google_news_unusable(hostname: str | None) -> str | None:
    if not hostname:
        return None
    h = hostname.lower()
    if "news.google." in h or h == "news.google.com":
        return (
            "Les URLs news.google.com / Google Actualités renvoient souvent une erreur ou une page sans "
            "og:description pour les robots. Ouvre l’article dans le navigateur et copie le lien direct "
            "du média (ex. reuters.com, lemonde.fr)."
        )
    return None


def _host_blocked(hostname: str | None) -> str | None:
    if not hostname:
        return "Hôte invalide"
    h = hostname.lower().rstrip(".")
    if h in ("localhost", "127.0.0.1", "0.0.0.0", "::1", "metadata.google.internal"):
        return "Hôte local / réservé interdit"
    try:
        addr = ipaddress.ip_address(h)
        if addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_multicast:
            return "IP privée ou non routable interdite"
    except ValueError:
        pass
    if h.endswith(".local") or h.endswith(".internal"):
        return "Domaine .local / .internal interdit"
    return None


def _meta_by_property(html_text: str, prop: str) -> str:
    esc = re.escape(prop)
    patterns = (
        rf'<meta\s+[^>]*property=["\']{esc}["\'][^>]*content=["\']([^"\']*)["\']',
        rf'<meta\s+[^>]*content=["\']([^"\']*)["\'][^>]*property=["\']{esc}["\']',
    )
    for pat in patterns:
        m = re.search(pat, html_text, re.I | re.DOTALL)
        if m:
            return _strip(m.group(1))
    return ""


def _meta_by_name(html_text: str, name: str) -> str:
    esc = re.escape(name)
    patterns = (
        rf'<meta\s+[^>]*name=["\']{esc}["\'][^>]*content=["\']([^"\']*)["\']',
        rf'<meta\s+[^>]*content=["\']([^"\']*)["\'][^>]*name=["\']{esc}["\']',
    )
    for pat in patterns:
        m = re.search(pat, html_text, re.I | re.DOTALL)
        if m:
            return _strip(m.group(1))
    return ""


def _title_tag(html_text: str) -> str:
    m = re.search(r"<title[^>]*>([^<]*)</title>", html_text, re.I | re.DOTALL)
    return _strip(m.group(1)) if m else ""


def _jsonld_best_text(html_text: str) -> tuple[str, str]:
    """
    Extrait description / headline depuis schema.org NewsArticle, Article, WebPage (souvent sur lemonde.fr, etc.).
    """
    best = ""
    for m in re.finditer(
        r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>',
        html_text,
        re.I,
    ):
        raw = m.group(1).strip()
        if not raw or raw.startswith("<!--"):
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue

        found: list[str] = []

        def walk(o: object) -> None:
            if isinstance(o, dict):
                types = o.get("@type")
                tlist = types if isinstance(types, list) else [types] if types else []
                tstrs = {str(x) for x in tlist if x}
                interesting = bool(
                    tstrs & {"NewsArticle", "Article", "WebPage", "BlogPosting", "ReportageNewsArticle"}
                )
                if interesting or "headline" in o or "description" in o:
                    for k in ("description", "headline", "name", "abstract"):
                        v = o.get(k)
                        if isinstance(v, str) and len(v.strip()) > 15:
                            found.append(v.strip())
                for v in o.values():
                    walk(v)
            elif isinstance(o, list):
                for x in o:
                    walk(x)

        walk(data)
        for s in found:
            if len(s) > len(best):
                best = s

    return best, "json-ld (schema.org)" if best else ""


@dataclass
class PostExtractionResult:
    post_url: str
    caption: str
    title: str
    snippet_source: str
    note: str | None
    html_sample_chars: int


def _download_html(url: str) -> str:
    try:
        with httpx.Client(timeout=FETCH_TIMEOUT_SEC, follow_redirects=True) as client:
            r = client.get(url, headers=_request_headers(url))
            r.raise_for_status()
            body = r.text
    except httpx.HTTPStatusError as e:
        code = e.response.status_code
        if code == 404:
            path_l = (urlparse(url).path or "").lower()
            demo_hint = ""
            if "article-test" in path_l or "/test/" in path_l or path_l.rstrip("/").endswith("/test"):
                demo_hint = (
                    " Les adresses de démo du type « article-test » n’existent souvent pas : ouvre un article réel "
                    "sur le média et copie l’URL depuis la barre d’adresse. "
                )
            raise ValueError(
                "HTTP 404 — le serveur du média a renvoyé « page introuvable » pour cette requête "
                "(URL fictive ou obsolète, paywall, ou blocage anti-bot)."
                + demo_hint
                + "Copie le lien depuis le navigateur après ouverture de la page, ou colle la légende à la main. "
                "Pour un test hors presse : par ex. une page GitHub publique (og:description souvent présente)."
            ) from e
        raise ValueError(
            f"HTTP {code} — le site refuse ou limite l’accès automatisé (essai avec un autre article ou texte manuel)."
        ) from e
    # httpx.RequestError (DNS, timeout, connexion refusée…) : laisser remonter pour fallback analyse URL

    return body[:MAX_RESPONSE_CHARS]


def _unreachable_post_result(url: str, host: str | None, exc: BaseException) -> PostExtractionResult:
    """
    Pas de HTML : on fournit quand même une « légende » synthétique pour que l’analyse crédibilité
    (URL, TLD, mots-clés, Groq) puisse conclure Suspicious / High Risk sans erreur bloquante.
    Accepte httpx.RequestError ou OSError (ex. Windows 11001 getaddrinfo) si la pile ne wrappe pas tout.
    """
    err_l = str(exc).lower()
    win_e = getattr(exc, "winerror", None)
    errno_e = getattr(exc, "errno", None)
    dnsish = (
        "getaddrinfo" in err_l
        or "11001" in str(exc)
        or "name or service not known" in err_l
        or "gaierror" in err_l
        or win_e == 11001
        or errno_e == 11001
    )
    if dnsish:
        reason = "nom de domaine introuvable (DNS)"
    elif "timed out" in err_l or isinstance(exc, httpx.TimeoutException):
        reason = "délai dépassé — hôte injoignable"
    elif "certificate" in err_l or "ssl" in err_l:
        reason = "erreur TLS / certificat"
    else:
        reason = "réseau — hôte injoignable"

    host_bit = (host or "hôte inconnu").strip()
    caption = (
        f"[Page non téléchargeable : {reason}.] "
        f"Lien typique d’hameçonnage, arnaque ou site jetable possible. Domaine : {host_bit}. URL complète : {url}"
    )
    return PostExtractionResult(
        post_url=url,
        caption=caption,
        title="",
        snippet_source="network_unreachable",
        note=(
            "Aucune page HTML reçue (DNS, timeout, etc.). Le score repose sur l’URL "
            "(TLD, mots-clés, HTTPS) et sur le texte synthétique ci-dessus."
        ),
        html_sample_chars=0,
    )


def fetch_and_extract_caption(post_url: str) -> PostExtractionResult:
    raw = (post_url or "").strip()
    if not raw:
        raise ValueError("URL vide")

    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Utilise une URL http ou https")

    host = parsed.hostname
    blocked = _host_blocked(host)
    if blocked:
        raise ValueError(blocked)

    gn = _google_news_unusable(host)
    if gn:
        raise ValueError(gn)

    url = parsed.geturl()
    try:
        html_text = _download_html(url)
    except httpx.RequestError as e:
        return _unreachable_post_result(url, host, e)
    except OSError as e:
        # Windows / stdlib : parfois errno 11001 sans passer par httpx.RequestError selon versions
        return _unreachable_post_result(url, host, e)

    og_desc = _meta_by_property(html_text, "og:description")
    og_title = _meta_by_property(html_text, "og:title")
    tw_desc = _meta_by_property(html_text, "twitter:description")
    if not tw_desc:
        tw_desc = _meta_by_name(html_text, "twitter:description")
    meta_desc = _meta_by_name(html_text, "description")
    page_title = _title_tag(html_text)
    ld_text, ld_src = _jsonld_best_text(html_text)

    caption = ""
    snippet_source = ""

    if og_desc:
        caption = og_desc
        snippet_source = "og:description"
    elif tw_desc:
        caption = tw_desc
        snippet_source = "twitter:description"
    elif ld_text:
        caption = ld_text
        snippet_source = ld_src
    elif meta_desc:
        caption = meta_desc
        snippet_source = "meta description"
    elif og_title:
        caption = og_title
        snippet_source = "og:title"
    elif page_title:
        caption = page_title
        snippet_source = "<title>"

    title = og_title or page_title or ""

    note = None
    if not caption:
        caption = (
            "(Aucune légende publique extraite — le HTML ne contient pas d’og:description ni de JSON-LD exploitable. "
            "Analyse limitée au domaine de l’URL.)"
        )
        snippet_source = "fallback"
        note = (
            "Colle la légende à la main dans « Texte à évaluer », ou vérifie que l’URL est bien celle de l’article "
            "(pas une page intermédiaire)."
        )

    return PostExtractionResult(
        post_url=url,
        caption=caption,
        title=title,
        snippet_source=snippet_source,
        note=note,
        html_sample_chars=len(html_text),
    )
