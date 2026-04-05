"""
Couche « agents » : orchestration explicite du pipeline source_credibility_api.

- Pipeline multimodal complet : `run_full_multimodal_pipeline` (équivalent historique de analyze_full).
- Catalogue documentaire : `AGENT_SPECS`, `FULL_MULTIMODAL_AGENT_ORDER`.
"""

from .catalog import (
    AGENT_SPECS,
    FULL_MULTIMODAL_AGENT_ORDER,
    POST_URL_AGENT_ORDER,
    SOURCE_TEXT_AGENT_ORDER,
)
from .pipeline import merge_devil_advocate_into_details, run_full_multimodal_pipeline
from .state import FullPipelineState

__all__ = [
    "AGENT_SPECS",
    "FULL_MULTIMODAL_AGENT_ORDER",
    "POST_URL_AGENT_ORDER",
    "SOURCE_TEXT_AGENT_ORDER",
    "FullPipelineState",
    "merge_devil_advocate_into_details",
    "run_full_multimodal_pipeline",
]
