"""
Helpers for URL parsing, domain extraction, and small string utilities.
Hackathon-friendly: stdlib only (urllib) — no tldextract required.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from urllib.parse import urlparse

# TLDs souvent abusés (hackathon heuristique)
SUSPICIOUS_TLDS = (".xyz", ".click", ".top", ".biz", ".loan", ".work", ".gq", ".tk", ".ml")


def normalize_url(url: str | None) -> str | None:
    """Return a string suitable for urlparse, or None if empty."""
    if not url or not isinstance(url, str):
        return None
    u = url.strip()
    if not u:
        return None
    # urlparse needs a scheme for netloc to populate
    if "://" not in u:
        u = "https://" + u
    return u


def extract_domain(url: str | None) -> tuple[str | None, str | None]:
    """
    Extract registrable-looking host from URL.
    Returns (hostname_lower, error_message_or_none).
    """
    raw = normalize_url(url)
    if not raw:
        return None, None
    try:
        parsed = urlparse(raw)
        host = (parsed.hostname or "").lower().strip()
        if not host:
            return None, "Could not parse hostname from URL"
        # Strip common www. for whitelist/blacklist matching
        if host.startswith("www."):
            host = host[4:]
        return host, None
    except Exception:
        return None, "Invalid URL"


def url_uses_https(url: str | None) -> bool:
    raw = normalize_url(url)
    if not raw:
        return True  # no URL → no penalty for missing HTTPS
    try:
        return urlparse(raw).scheme.lower() == "https"
    except Exception:
        return False


def hostname_has_suspicious_tld(hostname: str) -> bool:
    if not hostname:
        return False
    h = hostname.lower()
    return any(h.endswith(tld) for tld in SUSPICIOUS_TLDS)


def domain_label_entropy(hostname: str) -> tuple[float, bool]:
    """
    Entropie de Shannon sur le premier label (sous-domaine le plus à gauche).
    Les noms « aléatoires » ont souvent une entropie élevée.
    """
    if not hostname:
        return 0.0, False
    labels = hostname.split(".")
    main = labels[0] if labels else hostname
    if len(main) < 8:
        return 0.0, False
    counts = Counter(main)
    n = len(main)
    ent = -sum((c / n) * math.log2(c / n) for c in counts.values())
    # Seuil empirique hackathon : long label + haute entropie
    suspicious = len(main) >= 12 and ent >= 3.55
    return round(ent, 3), suspicious


def domain_suspicious_structure(hostname: str) -> bool:
    """
    Heuristic: long label, many digits, or several hyphens (typosquatting-style).
    """
    if not hostname:
        return False
    labels = hostname.split(".")
    main = labels[0] if labels else hostname
    if len(main) > 25:
        return True
    digit_ratio = sum(c.isdigit() for c in main) / max(len(main), 1)
    if digit_ratio > 0.2 and len(main) > 4:
        return True
    if main.count("-") >= 3:
        return True
    return False


def clamp01(x: float) -> float:
    return max(0.0, min(1.0, float(x)))


def count_repeated_words(text: str, min_len: int = 4) -> int:
    """Count words that appear more than twice (spammy repetition)."""
    words = re.findall(r"[A-Za-zÀ-ÿ']+", text.lower())
    if not words:
        return 0
    from collections import Counter

    c = Counter(w for w in words if len(w) >= min_len)
    return sum(1 for w, n in c.items() if n > 2)
