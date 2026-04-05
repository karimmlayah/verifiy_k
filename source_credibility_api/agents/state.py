"""
État partagé du pipeline multi-agents (analyse complète image + texte + source).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from source_analyzer import SourceCredibilityReport
from trust_fusion import FinalTrustDecision


@dataclass
class FullPipelineState:
    """Données qui circulent d’agent en agent (ordre défini dans pipeline.py)."""

    image_bytes: bytes
    filename: str
    content_type: str | None
    caption: str
    post_url: str | None

    context_raw: dict[str, Any] = field(default_factory=dict)
    source_report: SourceCredibilityReport | None = None
    devil_advocate: dict[str, Any] = field(default_factory=dict)
    source_dict: dict[str, Any] = field(default_factory=dict)
    fusion_decision: FinalTrustDecision | None = None
    explanation_text: str = ""
    combined_confidence: float = 0.0
    llm_out: dict[str, Any] = field(default_factory=dict)

    pipeline_log: list[str] = field(default_factory=list)

    def log_step(self, agent_id: str) -> None:
        self.pipeline_log.append(agent_id)
