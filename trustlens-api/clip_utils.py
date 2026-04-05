"""
TrustLens — multimodal consistency: CLIP + optional OCR fusion for document-like images.

Model: openai/clip-vit-base-patch32 (Hugging Face). The text encoder is English-biased;
see ``clip_caption_adapter`` for French caption handling (glossary + optional translation).

Multimodal fusion layer: see fusion_score.py (handoff: Firas Haouas).
"""

from __future__ import annotations

import logging
import os
import re
import warnings
from typing import Any

os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import torch
from PIL import Image
from transformers import CLIPModel, CLIPProcessor

import clip_caption_adapter
import document_detect
import fusion_score
import ocr_extract
import text_overlap

logger = logging.getLogger(__name__)

MODEL_ID = "openai/clip-vit-base-patch32"

_STOPWORDS = frozenset(
    "the a an and or for with from that this your you our are was were been being "
    "have has had not but what when where which who will can could should would".split()
)

_processor: CLIPProcessor | None = None
_model: CLIPModel | None = None
_device: str = "cpu"
_clip_text_max_len: int = 77

_VISUAL_PROBE_LABELS: list[str] = [
    "a photograph of a building or modern architecture",
    "a photograph of people in a meeting room or office",
    "a photograph of a computer or phone screen with user interface",
    "a photograph of food or a restaurant meal",
    "a photograph of a sports event or athletes",
    "a photograph of nature mountains trees or landscape",
    "a photograph of a street road or cars",
    "a photograph of a beach or ocean",
    "a photograph of a medical or hospital setting",
    "a photograph of a concert stage or audience",
    "a photograph of a dog or cat or pet",
    "a photograph of an airplane or airport",
    "a photograph of text document or presentation slide",
    "a photograph of fireworks or celebration at night",
    "a photograph of a wedding or formal event",
    "a photograph of a factory or industrial site",
]

_ALTERNATIVE_POOL: list[str] = [
    "a photograph of a city skyline at night",
    "a person playing sports outdoors",
    "a close-up of food on a plate",
    "a dog running in a park",
    "a cat sitting on a couch",
    "a landscape with mountains and trees",
    "a beach with ocean waves",
    "a car on a road",
    "a group of people in a meeting room",
    "a computer screen showing code",
    "a medical professional in a hospital",
    "a child playing with toys",
    "a forest path in autumn",
    "an airplane flying in the sky",
    "a boat on a lake",
    "a building with modern architecture",
    "a sunset over water",
    "a rainy street with umbrellas",
    "a concert with stage lights",
    "a farmer working in a field",
    "a snowy winter scene",
    "a desert with sand dunes",
    "a flower garden in bloom",
    "a kitchen interior",
    "a classroom with students",
    "wild animals in nature",
    "a bicycle on a trail",
    "fireworks in the night sky",
    "a wedding ceremony",
    "a birthday cake with candles",
]


def get_device() -> str:
    return "cuda" if torch.cuda.is_available() else "cpu"


def load_clip_model() -> None:
    global _processor, _model, _device, _clip_text_max_len
    _device = get_device()
    logger.info("Loading CLIP %s on %s …", MODEL_ID, _device)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        try:
            _processor = CLIPProcessor.from_pretrained(MODEL_ID, use_fast=True)
        except (TypeError, ValueError, OSError):
            _processor = CLIPProcessor.from_pretrained(MODEL_ID)
    _model = CLIPModel.from_pretrained(MODEL_ID)
    _clip_text_max_len = int(_model.config.text_config.max_position_embeddings)
    _model.eval()
    _model.to(_device)
    logger.info("CLIP ready (text max length=%s tokens).", _clip_text_max_len)


def _ensure_loaded() -> None:
    if _processor is None or _model is None:
        raise RuntimeError("CLIP model not loaded — call load_clip_model() at startup.")


def _image_from_upload(raw: bytes) -> Image.Image:
    from io import BytesIO

    return Image.open(BytesIO(raw)).convert("RGB")


def _processor_batch(image: Image.Image, texts: list[str]) -> dict:
    _ensure_loaded()
    assert _processor is not None
    inputs = _processor(
        text=texts,
        images=image,
        return_tensors="pt",
        padding=True,
        truncation=True,
        max_length=_clip_text_max_len,
    )
    return {k: v.to(_device) for k, v in inputs.items()}


def _cosines_image_texts(image: Image.Image, texts: list[str]) -> list[float]:
    if not texts:
        return []
    _ensure_loaded()
    assert _model is not None
    inputs = _processor_batch(image, texts)
    out = _model(**inputs)
    img = out.image_embeds / out.image_embeds.norm(dim=-1, keepdim=True)
    txt = out.text_embeds / out.text_embeds.norm(dim=-1, keepdim=True)
    row = (img @ txt.T).squeeze(0)
    return [float(row[i].item()) for i in range(row.shape[0])]


def _best_cosine_image_user_caption(image: Image.Image, caption: str) -> tuple[float, dict[str, Any]]:
    """Max cosine over original / glossary-English / translated variants when likely French."""
    variants, labels, meta = clip_caption_adapter.captions_for_openai_clip_scoring(caption)
    cos_list = _cosines_image_texts(image, variants)
    if not cos_list:
        return 0.0, meta
    best_i = max(range(len(cos_list)), key=lambda i: cos_list[i])
    meta = {**meta, "clip_caption_winning_variant": labels[best_i]}
    return cos_list[best_i], meta


def _tokens_from_caption(caption: str) -> set[str]:
    words = re.findall(r"[a-zA-ZÀ-ÿ]{3,}", caption.lower())
    return {w for w in words if w not in _STOPWORDS}


def _tokens_from_labels(labels: list[str]) -> set[str]:
    out: set[str] = set()
    for lab in labels:
        for w in re.findall(r"[a-z]{3,}", lab.lower()):
            if w not in _STOPWORDS:
                out.add(w)
    return out


def _caption_matches_visual_hypotheses(caption: str, hypotheses: list[str]) -> bool:
    ct = _tokens_from_caption(caption)
    lt = _tokens_from_labels(hypotheses)
    return bool(ct & lt)


def _apply_label_mismatch_penalty(
    status: str,
    confidence: str,
    reasoning: str,
    top_hypotheses: list[dict[str, Any]],
) -> tuple[str, str]:
    if status == "Misleading":
        return confidence, reasoning
    order = ("low", "medium", "high")
    try:
        idx = order.index(confidence)
    except ValueError:
        return confidence, reasoning
    if idx <= 0:
        return confidence, reasoning
    extra = (
        " Top visual hypotheses from CLIP do not share obvious keywords with the caption; "
        "confidence is downgraded one level as a cautionary signal."
    )
    return order[idx - 1], reasoning + extra


def _top_visual_hypotheses(image: Image.Image, k: int = 3) -> list[dict[str, Any]]:
    cos_list = _cosines_image_texts(image, _VISUAL_PROBE_LABELS)
    pairs = sorted(
        zip(_VISUAL_PROBE_LABELS, cos_list),
        key=lambda x: x[1],
        reverse=True,
    )[:k]
    return [{"label": lab, "cosine": round(c, 6)} for lab, c in pairs]


def _top_alternative_captions(image: Image.Image, user_caption: str, k: int = 3) -> list[dict[str, Any]]:
    user_lower = user_caption.strip().lower()
    candidates = [c for c in _ALTERNATIVE_POOL if c.lower() != user_lower]
    if not candidates:
        candidates = list(_ALTERNATIVE_POOL)
    cos_list = _cosines_image_texts(image, candidates)
    pairs = sorted(
        zip(candidates, cos_list),
        key=lambda x: x[1],
        reverse=True,
    )[:k]
    return [{"caption": cap, "cosine": round(c, 6)} for cap, c in pairs]


@torch.inference_mode()
def analyze_context(image: Image.Image, caption: str) -> dict[str, Any]:
    """
    Multimodal analysis: CLIP cosine + document detection + OCR overlap fusion.
    """
    cap = caption.strip()
    if not cap:
        raise ValueError("caption must be non-empty")

    clip_cosine, clip_cap_meta = _best_cosine_image_user_caption(image, cap)
    doc_cosines = _cosines_image_texts(image, document_detect.document_probe_texts())
    ocr_text = ocr_extract.extract_ocr_text(image)
    document_like, doc_probe_best = document_detect.is_document_like(image, ocr_text, doc_cosines)
    overlap_metrics = text_overlap.compute_text_alignment(ocr_text, cap)
    fusion = fusion_score.fuse_multimodal_scores(
        clip_cosine,
        document_like,
        ocr_text,
        overlap_metrics,
    )

    status, confidence = fusion_score.classify_from_scores(
        clip_cosine,
        document_like,
        fusion["fused_score_01"],
        fusion["used_ocr_fusion"],
    )

    ocr_overlap = float(overlap_metrics["combined_overlap"])
    explanation = fusion_score.build_fusion_explanation(
        status, cap, fusion["used_ocr_fusion"], ocr_overlap
    )
    reasoning = fusion_score.build_fusion_reasoning(
        status,
        clip_cosine,
        document_like,
        fusion["used_ocr_fusion"],
        fusion["fused_score_01"],
        ocr_overlap,
        len(ocr_text),
    )
    if clip_cap_meta.get("clip_caption_likely_french"):
        reasoning += (
            " French-style caption: CLIP score uses the best of the original text and English proxies "
            "(road/infra glossary and optional web translation) because the OpenAI CLIP text encoder is English-biased."
        )

    top_hypotheses: list[dict[str, Any]] = []
    alternatives: list[dict[str, Any]] = []
    try:
        top_hypotheses = _top_visual_hypotheses(image, k=3)
        alternatives = _top_alternative_captions(image, cap, k=3)
    except Exception as e:  # pragma: no cover
        logger.warning("Probe / alternative batch failed: %s", e)

    skip_hypothesis_penalty = bool(fusion["used_ocr_fusion"])
    if top_hypotheses and not skip_hypothesis_penalty:
        hyp_labels = [h["label"] for h in top_hypotheses]
        cap_tokens = _tokens_from_caption(cap)
        if (
            len(cap_tokens) >= 2
            and not _caption_matches_visual_hypotheses(cap, hyp_labels)
            and clip_cosine >= fusion_score.CLIP_MISLEADING_LT
        ):
            confidence, reasoning = _apply_label_mismatch_penalty(
                status, confidence, reasoning, top_hypotheses
            )

    clip_probe_promoted = False
    promoted_status, clip_probe_promoted = fusion_score.promoted_status_if_clip_beats_probes(
        status,
        fusion["used_ocr_fusion"],
        clip_cosine,
        top_hypotheses or None,
    )
    if clip_probe_promoted:
        status = promoted_status
        confidence = "medium"
        explanation = fusion_score.build_fusion_explanation(
            status, cap, fusion["used_ocr_fusion"], ocr_overlap
        )
        best_probe = max(float(h["cosine"]) for h in top_hypotheses)
        reasoning += (
            f" Caption cosine {round(clip_cosine, 4)} beats the strongest generic visual probe "
            f"({round(best_probe, 4)}) by ≥{fusion_score.CLIP_PROBE_OUTPERFORM_MARGIN}; upgraded to Consistent "
            "even though raw cosine is below the usual high-confidence band (0.55)."
        )

    score_components: dict[str, Any] = {
        "clip_backend": "openai_clip_vit_b32",
        "clip_probe_promoted_consistent": clip_probe_promoted,
        "document_like": document_like,
        "document_probe_best_cosine": round(doc_probe_best, 6),
        "ocr_source": ocr_extract.last_ocr_source(),
        "ocr_available": bool(ocr_text.strip()),
        "ocr_char_count": overlap_metrics.get("ocr_char_count", len(ocr_text)),
        "clip_cosine": fusion["clip_cosine"],
        "fused_score_01": fusion["fused_score_01"],
        "used_ocr_fusion": fusion["used_ocr_fusion"],
        "ocr_fusion_skipped_low_overlap": fusion.get("ocr_fusion_skipped_low_overlap", False),
        "ocr_overlap_combined": fusion["ocr_overlap_combined"],
        "ocr_jaccard": overlap_metrics.get("jaccard"),
        "ocr_substring_coverage": overlap_metrics.get("substring_coverage"),
        "phrase_boost": overlap_metrics.get("phrase_boost"),
        "rare_term_boost": overlap_metrics.get("rare_boost"),
    }
    score_components.update(clip_cap_meta)
    if ocr_text.strip():
        score_components["ocr_text_preview"] = ocr_text[:280] + ("…" if len(ocr_text) > 280 else "")

    return {
        "status": status,
        "context_score": fusion["context_score"],
        "confidence_level": confidence,
        "explanation": explanation,
        "reasoning": reasoning,
        "score_components": score_components,
        "top_visual_hypotheses": top_hypotheses or None,
        "alternative_captions": alternatives or None,
    }


def analyze_image_bytes(raw: bytes, caption: str) -> dict[str, Any]:
    image = _image_from_upload(raw)
    return analyze_context(image, caption)
