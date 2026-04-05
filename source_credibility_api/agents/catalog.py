"""
Métadonnées des agents — utilisées pour la doc (README) et introspection légère.
"""

from __future__ import annotations

from typing import TypedDict


class AgentSpec(TypedDict):
    id: str
    title: str
    description: str
    consumes: str
    produces: str


# Ordre d’exécution pour POST /analyze-full (agent → agent).
FULL_MULTIMODAL_AGENT_ORDER: tuple[str, ...] = (
    "trustlens_context",
    "source_credibility",
    "devil_advocate",
    "fusion",
    "narrator",
)

AGENT_SPECS: list[AgentSpec] = [
    {
        "id": "trustlens_context",
        "title": "Agent contexte visuel (TrustLens / CLIP)",
        "description": (
            "Appelle le service externe trustlens-api (HTTP POST /analyze-context) avec l’image et la légende. "
            "Produit le statut image–texte (Consistent / Misleading / Uncertain), le score et les champs d’explication CLIP."
        ),
        "consumes": "image_bytes, filename, content_type, caption",
        "produces": "context_raw",
    },
    {
        "id": "source_credibility",
        "title": "Agent crédibilité source",
        "description": (
            "Analyse heuristique du texte et de l’URL (domaine, patterns, etc.) et, si GROQ_API_KEY est définie, "
            "un jugement LLM sur le ton / risque du texte (Groq). Alimente source_report et details (groq_*)."
        ),
        "consumes": "caption, post_url",
        "produces": "source_report",
    },
    {
        "id": "devil_advocate",
        "title": "Agent avocat du diable (Groq)",
        "description": (
            "Second passage LLM structuré : contre-arguments, pistes si le verdict est trop optimiste ou trop alarmiste, "
            "et vérifications concrètes. Enrichit les détails avec devil_advocate."
        ),
        "consumes": "source_report, caption, post_url",
        "produces": "devil_advocate, source_dict (details enrichis)",
    },
    {
        "id": "fusion",
        "title": "Agent fusion transversale",
        "description": (
            "Combine le verdict CLIP (context_raw.status) et le profil source (Trusted / Suspicious / High Risk) "
            "via des règles déterministes (trust_fusion.final_trust_decision). Produit le verdict final et des flags croisés."
        ),
        "consumes": "context_raw, source_report",
        "produces": "fusion_decision",
    },
    {
        "id": "narrator",
        "title": "Agent narrateur / synthèse (Groq)",
        "description": (
            "Génère l’explication longue pour l’utilisateur (generate_explanation) à partir du contexte CLIP et du bloc source, "
            "et calcule une confiance combinée indicative."
        ),
        "consumes": "context_raw, source_dict, fusion_decision (implicite dans le texte)",
        "produces": "explanation_text, combined_confidence, llm_out",
    },
]

# Routes /analyze-source et /analyze-post-url : source puis avocat du diable uniquement (sans TrustLens ni fusion).
SOURCE_TEXT_AGENT_ORDER: tuple[str, ...] = (
    "source_credibility",
    "devil_advocate",
)

# /analyze-post-url : extraction OG/meta puis la même chaîne que le texte seul.
POST_URL_AGENT_ORDER: tuple[str, ...] = (
    "post_extraction",
    *SOURCE_TEXT_AGENT_ORDER,
)
