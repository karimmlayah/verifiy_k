# Verifyk

**Trust nothing. Verify everything.**  
Verifyk is a full-stack demo platform for **media authenticity**: AI-generated / deepfake signals (images & video), voice and text analysis, **image–caption consistency** (CLIP), and **source credibility** (heuristics + optional Groq). All third-party API keys stay on the **server**—never in the browser.

![License](https://img.shields.io/badge/license-private-lightgrey) ![Node](https://img.shields.io/badge/node-%3E%3D18-green) ![Python](https://img.shields.io/badge/python-3.10%2B-blue)

---

## Screenshots

> Add your own captures under [`docs/screenshots/`](docs/screenshots/README.md), then uncomment or adjust the lines below.

<!-- 
<p align="center">
  <img src="docs/screenshots/01-hero.png" alt="Verifyk hero" width="720" />
</p>
<p align="center">
  <img src="docs/screenshots/02-studio-media.png" alt="Media studio" width="720" />
</p>
-->

Until images are committed, the **Mermaid diagrams** below document the same architecture visually.

---

## Table of contents

1. [High-level architecture](#high-level-architecture)
2. [Repository layout](#repository-layout)
3. [Runtime & pipelines](#runtime--pipelines)
4. [Product areas (UI)](#product-areas-ui)
5. [HTTP surface (quick reference)](#http-surface-quick-reference)
6. [Prerequisites](#prerequisites)
7. [Setup](#setup)
8. [Environment variables](#environment-variables)
9. [Running locally](#running-locally)
10. [Build & preview](#build--preview)
11. [Deployment](#deployment)
12. [Mobile app (Capacitor)](#mobile-app-capacitor)
13. [Troubleshooting](#troubleshooting)
14. [Tech stack](#tech-stack)

---

## High-level architecture

The browser talks only to **Vite** (dev) or your static host. Vite **proxies** three backends so the front end can call `/api`, `/trustlens`, and `/source-cred` without CORS pain.

```mermaid
flowchart TB
  subgraph Browser
    UI[React app — Verifyk UI]
  end

  subgraph DevServer["Vite dev server"]
    PROXY[Proxy]
  end

  subgraph Node["Node.js — Express"]
    API["Menacraft API\nserver/index.mjs"]
  end

  subgraph Py1["Python — TrustLens"]
    TL["trustlens-api\nFastAPI + CLIP"]
  end

  subgraph Py2["Python — Source credibility"]
    SC["source_credibility_api\nFastAPI + Groq optional"]
  end

  UI -->|"/api/*"| PROXY
  UI -->|"/trustlens/*"| PROXY
  UI -->|"/source-cred/*"| PROXY

  PROXY -->|":8787 default"| API
  PROXY -->|":8000 default"| TL
  PROXY -->|":8090 default"| SC

  SC -.->|optional TRUSTLENS_INTERNAL_URL| TL
```

**Port discipline:** `TRUSTLENS_PORT` and `SOURCE_CREDIBILITY_PORT` **must differ**. If they match, the wrong service may answer `/health` behind a proxy (the dev script exits early when both autostart with the same port).

---

## Repository layout

| Path | Role |
|------|------|
| `src/` | React 19 + TypeScript UI (`App.tsx`, sections, summaries, Verifyk shell CSS) |
| `server/` | Express API: Sightengine, Winston, Pangram, Resemble, transcription, video frame extract |
| `trustlens-api/` | FastAPI: CLIP image–caption, URL extraction, OCR fusion |
| `source_credibility_api/` | FastAPI: source heuristics, post URL extraction, Groq, batch watch ; package **`agents/`** (pipeline agent → agent) |
| `scripts/dev.mjs` | **One command** to spawn API + Vite + optional uvicorn processes |
| `vite.config.ts` | Dev/preview proxy table |
| `.env.example` | Documented environment variables (copy to `.env`) |

---

## Runtime & pipelines

### Dev orchestration (`npm run dev` → `scripts/dev.mjs`)

Spawns (by default):

1. **Express** — `node server/index.mjs` (`API_PORT`, default `8787`)
2. **Vite** — dev server with proxies
3. **TrustLens** — `python -m uvicorn main:app` in `trustlens-api/` (`TRUSTLENS_PORT`, default `8000`) unless `TRUSTLENS_AUTOSTART=0`
4. **Source credibility** — uvicorn in `source_credibility_api/` (`SOURCE_CREDIBILITY_PORT`, default `8090`) unless `SOURCE_CREDIBILITY_AUTOSTART=0`

SIGINT/SIGTERM shuts down children cleanly.

```mermaid
sequenceDiagram
  participant D as dev.mjs
  participant E as Express :8787
  participant V as Vite
  participant T as TrustLens :8000
  participant S as SourceCred :8090

  D->>E: spawn
  D->>V: spawn
  D->>T: spawn (if autostart)
  D->>S: spawn (if autostart)
  Note over D: SIGINT → kill all children
```

### Pipeline — Part 1: Media & text (Express)

```mermaid
flowchart LR
  A[Upload / form] --> B{kind}
  B -->|image| C[Sightengine check.json\nmodels configurable]
  B -->|video| D[FFmpeg frame] --> C
  B -->|audio + file| E[Transcribe\nGroq / HF / OpenAI] --> F[Winston text]
  B -->|audio + URL| G[Resemble detect]
  B -->|text| H{provider}
  H -->|winston| F
  H -->|pangram| I[Pangram API]
```

- **Compare mode (UI):** second Sightengine call with `genai` only (no `deepfake`) to show interpretability, not just blocking.
- **Jury demo:** fetches sample image/video URLs, prints a one-page HTML report.

### Pipeline — Part 2: TrustLens (Python)

- **CLIP** (`openai/clip-vit-base-patch32`) for image–caption cosine; French captions may be adapted for the text encoder.
- **Document branch:** OCR (API Ninjas or Tesseract) + text overlap → fused score.
- **Presets** + **timeline** (latency, model id from `/health`).
- **“Send caption to Part 3”** dispatches `verifyk:fill-source-cred` (legacy: `menacraft:fill-source-cred`).

### Pipeline — Part 3: Source credibility (Python)

- Heuristics + optional **Groq** for text classification and explanations.
- **Post URL:** Open Graph / meta extraction (see `post_extractor.py`).
- **`/analyze-full`:** pipeline **multi-agents** (ordre fixe) : voir [Agents (source_credibility_api)](#agents-source_credibility_api) ; la réponse JSON inclut `pipeline_agents` et `pipeline_order`.
- **Batch watch:** URL list or RSS → rows, CSV, optional PDF (base64).
- **`/clip-devil-advocate`:** short Groq line on CLIP failure modes (memes, sarcasm, etc.) — utilisé par le front Partie 2, hors package `agents/`.

### Agents (`source_credibility_api`)

Le dossier **`source_credibility_api/agents/`** modélise le flux **agent → agent** (orchestration explicite en Python, sans framework multi-agents externe). Chaque étape est une classe dans `agents/pipeline.py` ; les rôles et E/S sont décrits dans `agents/catalog.py` (`AGENT_SPECS`).

#### Ordre du pipeline multimodal (`POST /analyze-full`)

```mermaid
flowchart LR
  A[trustlens_context] --> B[source_credibility]
  B --> C[devil_advocate]
  C --> D[fusion]
  D --> E[narrator]
```

| Agent `id` | Rôle |
|------------|------|
| `trustlens_context` | Appelle **TrustLens** (`TRUSTLENS_INTERNAL_URL` + `/analyze-context`) : CLIP image–légende. |
| `source_credibility` | Heuristiques texte/URL + **Groq** optionnel sur le texte (`analyze_source`). |
| `devil_advocate` | Second passage **Groq** : contre-analyse structurée ; enrichit `details.devil_advocate`. |
| `fusion` | Règles déterministes `trust_fusion.final_trust_decision` (CLIP + profil source). |
| `narrator` | **Groq** : explication longue `generate_explanation` + confiance combinée indicative. |

- **`/analyze-source`** : `SOURCE_TEXT_AGENT_ORDER` → `source_credibility` → `devil_advocate` (réponse JSON : `pipeline_agents`, `pipeline_order`).
- **`/analyze-post-url`** : `POST_URL_AGENT_ORDER` → `post_extraction` (OG / meta HTML) → `source_credibility` → `devil_advocate` — **pas** TrustLens ni fusion ; le JSON brut inclut aussi `pipeline_agents` / `pipeline_order` pour lever l’ambiguïté avec `/analyze-full`.

#### Fichiers

| Fichier | Rôle |
|---------|------|
| `agents/state.py` | `FullPipelineState` — données partagées le long du pipeline. |
| `agents/catalog.py` | `AGENT_SPECS`, ordres `FULL_MULTIMODAL_AGENT_ORDER` / `SOURCE_TEXT_AGENT_ORDER`. |
| `agents/pipeline.py` | Classes d’agents, `run_full_multimodal_pipeline`, `merge_devil_advocate_into_details`. |
| `agents/__init__.py` | Exports publics. |
| `analyze_full.py` | Point d’entrée mince : délègue à `run_full_multimodal_pipeline`. |

---

## Product areas (UI)

| Area | Anchor / section | What it does |
|------|------------------|--------------|
| **Landing** | Hero + marquee | Brand shell, CTA to studio |
| **Product** | `#vision` | Four “axis” cards explaining the approach |
| **Studio — Media & text** | `#etape1` | Image / video / audio / text flows |
| **Context** | `#partie2-trustlens` | TrustLens CLIP + URL analyze |
| **Source** | `#partie3-source-credibility` | Source + post URL + full pipeline + batch |
| **Roadmap** | `#suite` | Next steps copy |
| **CTA / footer** | Bottom | Links back to main sections |

---

## HTTP surface (quick reference)

### Express (`/api` via proxy)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | Key presence flags |
| POST | `/api/analyze` | Image / video / audio (multipart) |
| POST | `/api/analyze-text` | Winston or Pangram JSON body |
| POST | `/api/analyze-audio` | Dedicated audio route |

Multipart field **`sightengine_models`** (optional): e.g. `genai` or `genai,deepfake` for comparisons.

### TrustLens (proxied `/trustlens`)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/health` | `service: trustlens-api`, CLIP model id, OCR flags |
| POST | `/analyze-context` | multipart image + caption |
| POST | `/analyze-url` | JSON `{ url }` |

### Source credibility (proxied `/source-cred`)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/health` | `service: source-credibility`, Groq flag |
| POST | `/analyze-source` | Text + optional URL (`pipeline_agents` : 2 agents) |
| POST | `/analyze-post-url` | Extract OG + score (`pipeline_agents` : extraction + 2 agents) |
| POST | `/analyze-full` | Image + caption + pipeline agents (réponse : `pipeline_agents`, `pipeline_order`) |
| POST | `/batch-watch` | URLs / RSS batch |
| POST | `/clip-devil-advocate` | CLIP limits one-liner (Groq) |

---

## Prerequisites

- **Node.js** 18+ (20 LTS recommended)
- **npm** (ships with Node)
- **Python** 3.10+ with `pip`
- **FFmpeg** on the PATH for video frame extraction (or set `FFmpeg` path in `.env` per `.env.example`)
- API keys as needed (Sightengine for image/video; others optional per feature)

---

## Setup

```bash
git clone <your-repo-url> verifyk
cd verifyk
npm install
cp .env.example .env
# Edit .env — at minimum SIGHTENGINE_API_USER / SIGHTENGINE_API_SECRET for image & video.

pip install -r trustlens-api/requirements.txt
pip install -r source_credibility_api/requirements.txt
```

---

## Environment variables

The single source of truth is **`.env.example`**. Highlights:

| Variable | Typical use |
|----------|-------------|
| `SIGHTENGINE_API_USER`, `SIGHTENGINE_API_SECRET` | Image / video Sightengine |
| `API_PORT` | Express (default `8787`) |
| `TRUSTLENS_PORT` | TrustLens uvicorn (default `8000`) |
| `SOURCE_CREDIBILITY_PORT` | Source API (default `8090`) |
| `TRUSTLENS_AUTOSTART`, `SOURCE_CREDIBILITY_AUTOSTART` | Set `0` to skip Python in `npm run dev` |
| `GROQ_API_KEY` | Transcription + source credibility + CLIP devil text |
| `WINSTON_API_KEY`, `PANGRAM_API_KEY`, `RESEMBLE_API_TOKEN` | Optional providers |
| `API_NINJAS_KEY` | TrustLens OCR (recommended) |
| `TRUSTLENS_INTERNAL_URL` | Used by `analyze-full` in source API |

Never commit `.env`.

---

## Running locally

```bash
npm run dev
```

Then open the URL printed by Vite (usually **http://localhost:5173**).

**First TrustLens run** can take ~1 minute while CLIP loads.

Individual processes (if you disable autostart):

```bash
npm run dev:api    # Express only
npm run dev:vite   # Vite only — ensure API / Python ports match vite.config.ts

# TrustLens
cd trustlens-api && uvicorn main:app --reload --host 127.0.0.1 --port 8000

# Source credibility
cd source_credibility_api && python -m uvicorn main:app --reload --host 127.0.0.1 --port 8090
```

For a **temporary public link** (demo, phone test), see [Deployment → ngrok](#deployment).

---

## Build & preview

```bash
npm run build
npm run preview
```

> **Note:** `preview` uses the same Vite proxy config. You still need the backends running for API-dependent features.

---

## Deployment

Verifyk n’est **pas** un simple dossier statique : le navigateur charge l’UI via **Vite** (dev), et Vite **proxy** vers **Express** + **TrustLens** + **source_credibility_api** sur ta machine. Pour une **démo publique rapide**, le flux qu’on utilise est **ngrok sur le port Vite** — tout le reste reste en `localhost` derrière le proxy.

### Ce qui tourne en local (rappel)

| Composant | Port local typique | Chemins via le proxy Vite |
|-----------|-------------------|---------------------------|
| UI React (Vite) | **5173** | `/` |
| API Express | **8787** | `/api/*`, `POST /unified-post-analysis` |
| TrustLens | **8000** | `/trustlens/*` |
| Source credibility | **8090** | `/source-cred/*` |

Les clés (Sightengine, Winston, Groq, etc.) restent dans **`.env` côté serveur** — jamais dans le bundle front.

### Démo avec ngrok (méthode retenue)

**Objectif :** obtenir une URL **`https://…ngrok…`** qui ouvre **toute l’app** (studio, TrustLens, Partie 3, etc.) comme sur `localhost:5173`, sans exposer chaque port à la main.

1. Installer le CLI **ngrok** : [ngrok.com/download](https://ngrok.com/download).
2. Une fois : `ngrok config add-authtoken <TOKEN>` (tableau de bord ngrok → *Authtoken*).
3. **Terminal 1 :** `npm run dev` — attendre que Vite affiche l’URL locale (souvent `http://localhost:5173`).
4. **Terminal 2 :** `npm run tunnel` — tunnel **HTTP vers le port Vite** (adapter `NGROK_PORT` dans `.env` si ton Vite n’est pas sur 5173).
5. Ouvrir l’URL **HTTPS** affichée par ngrok (ex. `https://xxxx.ngrok-free.app`).

**Résultat :** un visiteur utilise uniquement le domaine ngrok ; le navigateur appelle `/api`, `/trustlens`, `/source-cred` sur **ce même hôte** ; Vite redirige vers les bons services locaux. **Ne pas** tunneliser seulement le port **8787** : sans Vite, pas d’UI ni de proxy.

**URL tronquée dans le terminal :** [http://127.0.0.1:4040](http://127.0.0.1:4040) → onglet ngrok → copier *Forwarding*.

**403 “host is not allowed” :** ce dépôt a `server.allowedHosts: true` dans `vite.config.ts` ; redémarrer `npm run dev` après modification.

**Gratuit :** l’URL change souvent à chaque session ; première visite possible avec page interstitielle ; le HMR via le tunnel peut être instable — acceptable pour démo.

### Checklist avant de partager le lien

- [ ] `npm run dev` actif (Express + Vite + Python si `npm run dev` les lance).
- [ ] TrustLens et source-cred joignables (sinon 502 sur certaines parties de l’UI).
- [ ] `npm run tunnel` actif sur le **port Vite**, pas seulement sur l’API Node.
- [ ] Les deux terminaux restent ouverts pendant la démo.

### Après la démo (hors scope détaillé ici)

- **Serveur fixe (VPS) :** build `npm run build`, servir `dist/` + **reverse proxy** des mêmes chemins (`/api`, `/unified-post-analysis`, `/trustlens`, `/source-cred`) vers les ports ci-dessus — voir `.env.example` et [Troubleshooting](#troubleshooting).
- **Application mobile :** [Mobile app (Capacitor)](#mobile-app-capacitor) — `VITE_API_BASE_URL` vers une origine HTTPS qui expose la même carte de routes (souvent le même reverse proxy qu’en prod, pas ngrok seul sauf essai court).

---

## Mobile app (Capacitor)

**Hybride** : l’UI React est packagée en statique dans `dist/`, puis embarquée dans une **WebView** native (Android / iOS). Il n’y a **pas** de proxy Vite sur l’appareil : définis **`VITE_API_BASE_URL`** au moment du build mobile (voir `.env.example`) pour pointer vers un serveur qui expose `/api`, `/unified-post-analysis`, `/trustlens` et `/source-cred` (reverse proxy recommandé).

### Prérequis

- **Android :** Android Studio, JDK 17+, SDK.  
- **iOS :** macOS + Xcode (impossible de compiler iOS depuis Windows).

### Première fois : projet natif

```bash
npm install
npx cross-env CAP_BUILD=1 npm run build
npx cap add android
# Sur macOS uniquement :
# npx cap add ios
```

Le premier build **doit** utiliser `CAP_BUILD=1` pour que Vite applique `base: './'` (chemins relatifs dans la WebView). Une fois `android/` créé, les mises à jour se font avec **`npm run build:cap`**.

### Build + synchronisation

```bash
# Exemple : URL du backend (PowerShell)
$env:VITE_API_BASE_URL="https://ton-serveur.example.com"
npm run build:cap
```

Sous bash : `export VITE_API_BASE_URL=https://...` puis `npm run build:cap`.

### Ouvrir dans l’IDE

```bash
npm run cap:open:android
npm run cap:open:ios
```

Pour tester en **HTTP** depuis l’émulateur Android, configure la **network security** Android ou passe par HTTPS / tunnel (ngrok, etc.).

### Identité de l’app

Modifie `appId` et `appName` dans **`capacitor.config.ts`** avant publication sur les stores.

---

## Troubleshooting

| Symptom | Likely cause |
|---------|----------------|
| JSON parse error / “not JSON” on analyze | Express not running or wrong `API_PORT` vs Vite proxy |
| `/trustlens` 502 | TrustLens not started or wrong port |
| `/source-cred` returns wrong `service` in `/health` | Port clash with TrustLens — fix `.env` ports |
| Video analyze fails on Windows | Install system FFmpeg or set `FFMPEG_PATH` |
| TrustLens OCR always off | Set `API_NINJAS_KEY` or install Tesseract + `pytesseract` |
| Capacitor app: APIs never load | Set `VITE_API_BASE_URL` at **build** time; one origin should proxy `/api`, `/unified-post-analysis`, `/trustlens`, `/source-cred` |
| Blank WebView / missing assets | Rebuild with `npm run build:cap` (`base: './'` via `CAP_BUILD=1`) |
| **403** on ngrok URL (“host is not allowed”) | `vite.config.ts` must set `server.allowedHosts: true`; restart `npm run dev` ([Deployment](#deployment)) |
| ngrok shows **502** to Vite | `npm run dev` not running or wrong `NGROK_PORT` vs Vite port |

---

## Tech stack

| Layer | Technologies |
|-------|----------------|
| UI | React 19, TypeScript, Vite, CSS (Verifyk shell + legacy `menacraft.css` modules) |
| Mobile | Capacitor 7 (Android / iOS WebView, `webDir: dist`) |
| Media API | Node.js, Express, Multer, Axios, ffmpeg-static / FFmpeg, FormData |
| External APIs | Sightengine, Winston AI, Pangram, Resemble, Groq Whisper-compatible, OpenAI optional |
| TrustLens | FastAPI, PyTorch, Transformers CLIP, optional OCR |
| Source API | FastAPI, httpx, Groq, feedparser / fpdf2 for batch exports |

---

## License

This repository is **private** (`package.json` has `"private": true`). Add an explicit `license` field and update this section when you publish or open-source the project.

---

## Contributing

Issues and PRs welcome. Keep secrets out of git; use `.env` locally and document new variables in `.env.example`.

---

## Présentation business

Deck Canva : [https://canva.link/5dfgukrfyuhcml7](https://canva.link/5dfgukrfyuhcml7)
