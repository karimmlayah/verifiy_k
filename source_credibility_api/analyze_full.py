"""
Orchestration multimodale : délégation au pipeline agents (voir agents/).
"""

from __future__ import annotations

from typing import Any

from agents.pipeline import run_full_multimodal_pipeline


async def run_analyze_full(
    image_bytes: bytes,
    filename: str,
    content_type: str | None,
    caption: str,
    post_url: str | None,
) -> dict[str, Any]:
    """Pipeline complet agent → agent (TrustLens → source → avocat du diable → fusion → narrateur)."""
    return await run_full_multimodal_pipeline(
        image_bytes,
        filename,
        content_type,
        caption,
        post_url,
    )
