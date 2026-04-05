# TrustLens AI — Backend API

FastAPI service that scores **image–caption consistency** with **OpenAI CLIP** (`openai/clip-vit-base-patch32` on Hugging Face).

## Logs TensorFlow (console)

Si tu vois encore des messages `tensorflow` / oneDNN au démarrage, le module `clip_utils` fixe déjà :

- `TF_ENABLE_ONEDNN_OPTS=0`
- `TF_CPP_MIN_LOG_LEVEL=3`

Tu peux aussi les exporter dans ton shell avant `uvicorn`.

## Intégration site Menacraft (même site)

- Le front Vite proxifie **`/trustlens`** → `http://127.0.0.1:8000` (port configurable via **`TRUSTLENS_PORT`** à la racine du projet dans `.env`).
- Lance **deux processus** : `npm run dev` (Menacraft) **et** `uvicorn main:app --reload --host 127.0.0.1 --port 8000` dans `trustlens-api`.
- Section **Partie 2 — TrustLens** dans l’UI : ancre `#partie2-trustlens`.

## Setup

```bash
cd trustlens-api
python -m venv .venv
.venv\Scripts\activate   # Windows
# source .venv/bin/activate  # macOS / Linux

pip install -r requirements.txt
```

First run downloads CLIP weights (~600 MB) from Hugging Face.

## Run

```bash
cd trustlens-api
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

- API docs: http://localhost:8000/docs  
- Health: `GET /health`  
- Analyze: `POST /analyze-context` (multipart: `image` + form field `caption`)  
- **From URL:** `POST /analyze-url` (JSON `{"url":"https://…"}`) — plusieurs `User-Agent` (navigateur, `facebookexternalhit`, mobile Instagram), Open Graph / Twitter, JSON-LD, et pour Instagram des champs type `display_url` / `accessibility_caption` dans le HTML. Les posts privés ou pages login peuvent encore échouer.

### Example (curl)

```bash
curl -X POST "http://localhost:8000/analyze-context" ^
  -F "image=@photo.jpg" ^
  -F "caption=A dog playing in the snow"
```

## OCR (optional but recommended)

1. Install [Tesseract for Windows](https://github.com/UB-Mannheim/tesseract/wiki) (or add `tesseract` to PATH on Linux/macOS).  
2. `pip install pytesseract python-dotenv` inside `trustlens-api`.  
3. Optional: in the repo root `.env`, set `TRUSTLENS_TESSERACT_CMD=C:\Program Files\Tesseract-OCR\tesseract.exe` if the installer did not add Tesseract to PATH.  
4. `GET /health` returns `"ocr_available": true` when ready.

`main.py` loads `minacraft/.env` via `python-dotenv` so the same file can hold `TRUSTLENS_TESSERACT_CMD`.

## Response (`POST /analyze-context`, `POST /analyze-url`)

- **Natural / photo-like images**: `status` uses **raw CLIP cosine** in [-1, 1] with thresholds **0.30 / 0.55** (`fusion_score.CLIP_*`).
- **Document-like images** (CLIP document probes **or** long OCR): **fuse** CLIP + OCR–caption overlap into `fused_score_01` ∈ [0, 1], then map to `context_score` ∈ [-1, 1]. Thresholds **0.38 / 0.58** (`FUSED_*` in `fusion_score.py`). See `score_components` for transparency.

```json
{
  "status": "Consistent",
  "context_score": 0.41,
  "confidence_level": "high",
  "explanation": "OCR text from the image aligns with the caption; multimodal fusion …",
  "reasoning": "CLIP image–text cosine=0.36. Document-like image: fused score=0.712 …",
  "score_components": {
    "document_like": true,
    "ocr_available": true,
    "clip_cosine": 0.36,
    "fused_score_01": 0.712,
    "used_ocr_fusion": true,
    "ocr_overlap_combined": 0.81
  },
  "top_visual_hypotheses": [],
  "alternative_captions": []
}
```

| Field | Meaning |
|--------|---------|
| `context_score` | Decision score in [-1, 1] (mapped from fusion when `used_ocr_fusion`). |
| `score_components` | CLIP vs OCR breakdown for judges / debugging. |
| `reasoning` | English justification (which path and thresholds). |

`POST /analyze-url` adds `extracted` (source URL, image URL, caption from meta).

**Contact / attribution (hackathon):** Firas Haouas — multimodal fusion design (`fusion_score.py`).

## Notes

- **GPU**: CUDA when available.
- **CORS**: `*` for demos.
- **Tuning**: thresholds in `fusion_score.py` (`CLIP_*`, `FUSED_*`, `W_CLIP_DOC`, `W_OCR_DOC`); lexicon boosts in `text_overlap.py`.
