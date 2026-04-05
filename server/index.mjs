import { loadProjectEnv } from './loadProjectEnv.mjs'
import express from 'express'
import multer from 'multer'
import cors from 'cors'
import FormData from 'form-data'
import axios from 'axios'
import { extractFrameFromVideo } from './extractVideoFrame.mjs'
import { normalizeWinstonLanguage } from './winstonLanguages.mjs'
import { transcribeAudioBuffer, hasAnyTranscriptionProvider } from './transcribeAudio.mjs'
import { padTextForWinstonApi } from './winstonPad.mjs'
import { envelopePangramResponse, postPangramTextDetect } from './pangramText.mjs'
import { envelopeResemble, postResembleDeepfakeDetect } from './resembleDetect.mjs'
import { fetchUrlAsBuffer, fetchUrlAsString, parsePublicHttpUrl } from './fetchRemoteSafe.mjs'
import { htmlToPlainText } from './htmlToText.mjs'
import { extractOgImageUrl } from './htmlMetaExtract.mjs'

loadProjectEnv()

const user = process.env.SIGHTENGINE_API_USER
const secret = process.env.SIGHTENGINE_API_SECRET
const winstonKey = (process.env.WINSTON_API_KEY || '').trim()
const pangramKey = (process.env.PANGRAM_API_KEY || '').trim()
const resembleToken = (process.env.RESEMBLE_API_TOKEN || '').trim()
const transcriptionConfigured = hasAnyTranscriptionProvider()
const port = Number(process.env.API_PORT || 8787)

const SIGHTENGINE_IMAGE_URL = 'https://api.sightengine.com/1.0/check.json'
const WINSTON_DETECT_URL = 'https://api.gowinston.ai/v2/ai-content-detection'
const WINSTON_MIN_TEXT = 10
const OPENAI_WHISPER_MAX_BYTES = 25 * 1024 * 1024

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 150 * 1024 * 1024 },
})

/** Sightengine `models` : genai, deepfake ou les deux (ordre libre). */
function normalizeSightengineModels(raw) {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
  if (!s || s === 'full' || s === 'genai,deepfake' || s === 'deepfake,genai') return 'genai,deepfake'
  const allowed = new Set(['genai', 'deepfake'])
  const parts = s
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  const cleaned = [...new Set(parts.filter((p) => allowed.has(p)))]
  if (!cleaned.length) return 'genai,deepfake'
  return cleaned.join(',')
}

const app = express()
app.use(cors({ origin: true }))
app.use(express.json({ limit: '400kb' }))

/** Évite « Cannot GET / » si on ouvre le port API dans le navigateur par erreur. */
app.get('/', (_req, res) => {
  res.type('html').send(`<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Verifyk — API</title></head>
<body style="font-family:system-ui,sans-serif;padding:1.75rem;max-width:32rem;line-height:1.5;color:#111">
<h1 style="font-size:1.1rem">Port API (Express)</h1>
<p>Ce port sert <strong>l’API</strong> (<code>/api/*</code>, etc.), pas l’interface graphique.</p>
<p><strong>Pour l’app Verifyk</strong> : lance <code>npm run dev</code> dans le projet et ouvre l’URL affichée par Vite (souvent <a href="http://localhost:5173">http://localhost:5173</a>).</p>
<p>Test rapide API : <a href="/api/health">GET /api/health</a></p>
</body></html>`)
})

async function postSightengine(url, form) {
  return axios.post(url, form, {
    headers: form.getHeaders(),
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    validateStatus: () => true,
  })
}

async function postWinstonAiContentDetection(text, language) {
  return axios.post(
    WINSTON_DETECT_URL,
    {
      text,
      version: 'latest',
      sentences: false,
      language,
    },
    {
      headers: {
        Authorization: `Bearer ${winstonKey}`,
        'Content-Type': 'application/json',
      },
      validateStatus: () => true,
      timeout: 120_000,
    },
  )
}

function envelopeWinston(r, noteOverride) {
  const base = r.data && typeof r.data === 'object' ? r.data : {}
  return {
    ...base,
    menacraft_provider: 'winston',
    menacraft_note:
      noteOverride ??
      'Winston AI — score « humain » 0–100 (plus c’est haut, plus le texte est estimé rédigé par un humain). Coût : ~1 crédit par mot.',
  }
}

/** Voix : option Resemble (URL HTTPS publique) OU fichier → transcription + Winston. */
async function handleAudioVoiceAnalysis(req, res, file) {
  const resembleUrl = String(req.body?.resemble_url ?? req.body?.resembleUrl ?? '').trim()

  if (resembleUrl) {
    if (!resembleToken) {
      return res.status(500).json({
        error:
          'Clé Resemble manquante. Ajoute RESEMBLE_API_TOKEN dans .env (voir .env.example). L’API attend une URL HTTPS publique du média.',
        menacraft_provider: 'resemble',
      })
    }
    let parsed
    try {
      parsed = new URL(resembleUrl)
    } catch {
      return res.status(400).json({
        error: 'URL Resemble invalide.',
        menacraft_provider: 'resemble',
      })
    }
    if (parsed.protocol !== 'https:') {
      return res.status(400).json({
        error:
          'Resemble exige une URL **https** accessible publiquement (sans authentification) pour télécharger le fichier audio/vidéo.',
        menacraft_provider: 'resemble',
      })
    }
    try {
      const r = await postResembleDeepfakeDetect(resembleUrl)
      let extra = ''
      if (file?.buffer?.length) {
        extra =
          ' Un fichier a aussi été joint : il n’est pas envoyé à Resemble (seule l’URL est utilisée). Pour transcription + Winston, enlève l’URL Resemble et envoie uniquement le fichier.'
      }
      const payload = envelopeResemble(r, extra)
      payload.menacraft_resemble_url_used = resembleUrl
      return res.status(r.status).json(payload)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Erreur serveur'
      return res.status(502).json({ error: msg, menacraft_provider: 'resemble' })
    }
  }

  if (!file?.buffer) {
    return res.status(400).json({
      error:
        'Fournis un fichier audio (champ file) **ou** une URL HTTPS publique du média pour Resemble (champ resemble_url).',
    })
  }

  if (!winstonKey) {
    return res.status(500).json({
      error: 'Clé Winston AI manquante. Ajoute WINSTON_API_KEY dans .env pour analyser la transcription.',
    })
  }
  if (file.size > OPENAI_WHISPER_MAX_BYTES) {
    return res.status(413).json({
      error:
        'Fichier audio trop volumineux pour la transcription (limite ~25 Mo avec Groq/OpenAI). Raccourcis ou compresse le fichier.',
    })
  }
  const language = normalizeWinstonLanguage(req.body?.language)
  const tr = await transcribeAudioBuffer(file.buffer, {
    filename: file.originalname || 'audio.mp3',
    contentType: file.mimetype || 'application/octet-stream',
    language,
  })
  if (!tr.ok) {
    return res.status(tr.status).json({
      error: tr.error,
      menacraft_provider: 'transcription',
    })
  }
  const transcript = tr.text
  if (transcript.length < WINSTON_MIN_TEXT) {
    return res.status(422).json({
      error: `Transcription trop courte (${transcript.length} car.) : parle plus longtemps ou vérifie que le fichier contient de la voix claire.`,
      menacraft_transcript: transcript,
      menacraft_provider: 'transcription',
    })
  }
  const { text: textForWinston, wasPadded } = padTextForWinstonApi(transcript)
  const r = await postWinstonAiContentDetection(textForWinston, language)
  const payload = {
    ...envelopeWinston(r),
    menacraft_audio_transcript: transcript,
    menacraft_transcription_provider: tr.provider,
  }
  if (wasPadded) payload.menacraft_winston_text_padded = true
  return res.status(r.status).json(payload)
}

/**
 * Même flux que l’upload image : POST check.json, models genai+deepfake, champ media.
 * Utilisé pour les fichiers image ET pour une frame JPEG extraite d’une vidéo.
 */
async function runImageApiCheck(
  mediaBuffer,
  { filename, contentType },
  responseExtras = {},
  models = 'genai,deepfake',
) {
  const form = new FormData()
  form.append('api_user', user)
  form.append('api_secret', secret)
  form.append('models', models)
  form.append('media', mediaBuffer, {
    filename,
    contentType,
  })
  const r = await postSightengine(SIGHTENGINE_IMAGE_URL, form)
  const base = r.data && typeof r.data === 'object' ? r.data : {}
  const data = {
    ...base,
    ...responseExtras,
    menacraft_sightengine_models: models,
  }
  return { httpStatus: r.status, data }
}

function trustlensInternalBase() {
  return (process.env.TRUSTLENS_INTERNAL_URL || `http://127.0.0.1:${process.env.TRUSTLENS_PORT || '8000'}`).replace(
    /\/$/,
    '',
  )
}

function sourceCredInternalBase() {
  return (
    process.env.SOURCE_CREDIBILITY_INTERNAL_URL ||
    `http://127.0.0.1:${process.env.SOURCE_CREDIBILITY_PORT || '8090'}`
  ).replace(/\/$/, '')
}

function pickLongestCaption(...parts) {
  const c = parts.filter((p) => typeof p === 'string' && p.trim())
  if (!c.length) return ''
  return c.sort((a, b) => b.trim().length - a.trim().length)[0].trim()
}

async function postInternalAnalyzeUrl(baseUrl, path, jsonBody, timeoutMs = 120_000) {
  try {
    const r = await axios.post(`${baseUrl}${path}`, jsonBody, {
      timeout: timeoutMs,
      validateStatus: () => true,
      headers: { 'Content-Type': 'application/json' },
    })
    if (r.status >= 200 && r.status < 300 && r.data && typeof r.data === 'object') {
      return { ok: true, data: r.data }
    }
    const d = r.data?.detail
    const err =
      typeof d === 'string' ? d : Array.isArray(d) ? d.map((x) => x?.msg || x).join('; ') : `HTTP ${r.status}`
    return { ok: false, error: err || `HTTP ${r.status}`, status: r.status }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: msg }
  }
}

/**
 * Partie 4 — une URL de post : TrustLens (image↔légende), crédibilité source, Sightengine (image IA), Winston (texte IA).
 * Deux chemins : `/api/unified-post-analysis` et `/unified-post-analysis` (proxy Vite dédié — évite les 404 si /api est mal routé).
 */
async function unifiedPostAnalysisHandler(req, res) {
  let pageUrl = String(req.body?.url ?? '').trim()
  if (!pageUrl) {
    return res.status(400).json({ error: 'Indique une URL de post ou d’article (champ url).' })
  }
  if (!/^https?:\/\//i.test(pageUrl)) {
    pageUrl = `https://${pageUrl}`
  }
  const parsed = parsePublicHttpUrl(pageUrl)
  if ('error' in parsed && parsed.error) {
    return res.status(400).json({ error: parsed.error })
  }
  const href = parsed.href

  const out = {
    ok: true,
    input_url: href,
    trustlens: null,
    trustlens_error: null,
    source_credibility: null,
    source_credibility_error: null,
    sightengine: null,
    sightengine_error: null,
    winston: null,
    winston_error: null,
    meta: {
      caption_used_for_text: null,
      image_url_used: null,
      note: null,
    },
  }

  const tlBase = trustlensInternalBase()
  const scBase = sourceCredInternalBase()

  let pageHtml = ''
  const [tlR, scR, pageFetch] = await Promise.all([
    postInternalAnalyzeUrl(tlBase, '/analyze-url', { url: href }),
    postInternalAnalyzeUrl(scBase, '/analyze-post-url', { url: href }),
    fetchUrlAsString(href, { maxBytes: 2_000_000, browserLike: true }).catch(() => ({ ok: false })),
  ])

  if (tlR.ok) {
    out.trustlens = tlR.data
  } else {
    out.trustlens_error = tlR.error || 'TrustLens indisponible.'
  }

  if (scR.ok) {
    out.source_credibility = scR.data
  } else {
    out.source_credibility_error = scR.error || 'API crédibilité source indisponible.'
  }

  if (pageFetch.ok && pageFetch.text) {
    pageHtml = pageFetch.text
  }

  const htmlPlain = pageHtml ? htmlToPlainText(pageHtml).trim() : ''
  const capSc = scR.ok ? scR.data?.extraction?.caption_extracted : null
  const capTl = tlR.ok ? tlR.data?.extracted?.caption_used : null
  const titleTl = tlR.ok ? tlR.data?.extracted?.title_snippet : null

  let textForWinston = pickLongestCaption(capSc, capTl, titleTl, htmlPlain)
  out.meta.caption_used_for_text = textForWinston || null

  if (textForWinston.length < WINSTON_MIN_TEXT && pageHtml && htmlPlain.length >= textForWinston.length) {
    textForWinston = htmlPlain || textForWinston
    out.meta.caption_used_for_text = textForWinston || null
  }

  let imageUrlAbs = null
  if (tlR.ok && tlR.data?.extracted?.image_url) {
    try {
      imageUrlAbs = new URL(String(tlR.data.extracted.image_url).trim(), href).href
    } catch {
      imageUrlAbs = null
    }
  }
  if (!imageUrlAbs && pageHtml) {
    imageUrlAbs = extractOgImageUrl(pageHtml, href)
  }
  out.meta.image_url_used = imageUrlAbs

  const runSightWinston = []
  if (user && secret && imageUrlAbs) {
    runSightWinston.push(
      (async () => {
        const imgParsed = parsePublicHttpUrl(imageUrlAbs)
        if ('error' in imgParsed && imgParsed.error) {
          out.sightengine_error = imgParsed.error
          return
        }
        try {
          const fr = await fetchUrlAsBuffer(imgParsed.href, {
            maxBytes: 25 * 1024 * 1024,
            browserLike: true,
          })
          if (!fr.ok) {
            out.sightengine_error = fr.error || 'Téléchargement image impossible.'
            return
          }
          if (!fr.contentType?.startsWith('image/')) {
            out.sightengine_error = `Type non image : ${fr.contentType || 'inconnu'}`
            return
          }
          const models = normalizeSightengineModels('genai,deepfake')
          const { httpStatus, data } = await runImageApiCheck(
            fr.buffer,
            {
              filename: 'post-preview.jpg',
              contentType: fr.contentType || 'image/jpeg',
            },
            {
              menacraft_note:
                'Image du post (TrustLens / Open Graph) : même pipeline genai + deepfake que l’étape Médias.',
              menacraft_unified_post: true,
            },
            models,
          )
          const payload = {
            ...data,
            menacraft_provider: 'sightengine',
            menacraft_client_filename: null,
            menacraft_analyze_kind: 'image',
          }
          out.sightengine = { httpStatus, data: payload }
          if (httpStatus < 200 || httpStatus >= 300) {
            out.sightengine_error = typeof data?.error === 'object' ? JSON.stringify(data.error) : String(data?.error || httpStatus)
          }
        } catch (e) {
          out.sightengine_error = e instanceof Error ? e.message : String(e)
        }
      })(),
    )
  } else if (!user || !secret) {
    out.sightengine_error = 'Clés Sightengine absentes (.env).'
  } else {
    out.sightengine_error = 'Aucune image exploitable (TrustLens / meta og:image).'
  }

  if (winstonKey && textForWinston.length >= WINSTON_MIN_TEXT) {
    runSightWinston.push(
      (async () => {
        try {
          const lang = normalizeWinstonLanguage('auto')
          const { text: tw, wasPadded } = padTextForWinstonApi(textForWinston)
          const wr = await postWinstonAiContentDetection(tw, lang)
          const payload = envelopeWinston(
            wr,
            'Texte du post (extrait page / TrustLens / crédibilité source) — Winston, même logique que l’étape Texte.',
          )
          if (wasPadded) {
            payload.menacraft_winston_text_padded = true
          }
          payload.menacraft_unified_post = true
          out.winston = { httpStatus: wr.status, data: payload }
          if (wr.status < 200 || wr.status >= 300) {
            out.winston_error = String(payload?.error || wr.status)
          }
        } catch (e) {
          out.winston_error = e instanceof Error ? e.message : String(e)
        }
      })(),
    )
  } else if (!winstonKey) {
    out.winston_error = 'Clé Winston absente (.env).'
  } else {
    out.winston_error = `Texte trop court pour Winston (minimum ${WINSTON_MIN_TEXT} caractères après extraction).`
  }

  await Promise.all(runSightWinston)

  const anyCore = out.trustlens || out.source_credibility || out.sightengine || out.winston
  if (!anyCore) {
    out.ok = false
    out.meta.note =
      'Aucun module n’a renvoyé de résultat : vérifie que TrustLens (port 8000) et source-credibility (8090) tournent, et les clés .env.'
    return res.status(502).json(out)
  }

  if (!out.trustlens && !out.source_credibility) {
    out.meta.note =
      'TrustLens et crédibilité source ont échoué : scores image–légende et confiance éditoriale peuvent manquer.'
  }

  return res.json(out)
}

app.post('/api/unified-post-analysis', unifiedPostAnalysisHandler)
app.post('/unified-post-analysis', unifiedPostAnalysisHandler)

app.post('/api/analyze-text', async (req, res) => {
  const provider = String(req.body?.provider || 'winston').trim().toLowerCase()
  if (provider !== 'winston' && provider !== 'pangram') {
    return res.status(400).json({ error: 'Fournisseur inconnu : utiliser winston ou pangram.' })
  }

  const sourceUrlRaw = String(req.body?.source_url ?? req.body?.sourceUrl ?? '').trim()
  let text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
  let menacraftSourceUrl = null

  if (sourceUrlRaw) {
    const parsed = parsePublicHttpUrl(sourceUrlRaw)
    if ('error' in parsed && parsed.error) {
      return res.status(400).json({ error: parsed.error })
    }
    let fetchRes
    try {
      fetchRes = await fetchUrlAsString(parsed.href, { maxBytes: 2_000_000 })
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Échec du téléchargement.'
      return res.status(502).json({ error: msg })
    }
    if (!fetchRes.ok) {
      return res.status(fetchRes.status >= 400 && fetchRes.status < 600 ? fetchRes.status : 502).json({
        error: fetchRes.error || 'Échec du téléchargement.',
      })
    }
    const ct = fetchRes.contentType || ''
    let extracted = ''
    if (ct.includes('text/html') || ct.includes('application/xhtml') || ct === '') {
      extracted = htmlToPlainText(fetchRes.text)
    } else if (ct === 'application/octet-stream') {
      const head = fetchRes.text.slice(0, 2000).trimStart().toLowerCase()
      if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
        extracted = htmlToPlainText(fetchRes.text)
      } else {
        return res.status(415).json({
          error:
            'Le serveur a renvoyé application/octet-stream sans HTML détectable. Colle le texte ou utilise une URL qui renvoie text/html.',
          menacraft_source_url: sourceUrlRaw,
        })
      }
    } else if (ct.startsWith('text/plain')) {
      extracted = fetchRes.text.trim()
    } else {
      return res.status(415).json({
        error: `Type de contenu non pris en charge pour extraction : ${ct || 'inconnu'}. Utilise une page HTML ou colle le texte.`,
        menacraft_source_url: sourceUrlRaw,
      })
    }
    if (!extracted.trim()) {
      return res.status(422).json({
        error:
          'Aucun texte exploitable extrait depuis cette URL (page vide, surtout JavaScript, ou format non lisible).',
        menacraft_source_url: sourceUrlRaw,
      })
    }
    text = extracted.trim()
    menacraftSourceUrl = sourceUrlRaw
  }

  if (provider === 'pangram') {
    if (text.length < 1) {
      return res.status(400).json({ error: 'Texte vide.' })
    }
  } else if (text.length < WINSTON_MIN_TEXT) {
    return res.status(400).json({
      error: `Texte trop court : au moins ${WINSTON_MIN_TEXT} caractères.`,
    })
  }
  if (text.length > 150_000) {
    return res.status(400).json({ error: 'Texte trop long (max. 150 000 caractères).' })
  }

  if (provider === 'pangram') {
    if (!pangramKey) {
      return res.status(500).json({
        error: 'Clé Pangram manquante. Ajoute PANGRAM_API_KEY dans .env (voir .env.example).',
      })
    }
    try {
      const r = await postPangramTextDetect(text, pangramKey)
      const payload = envelopePangramResponse(r)
      if (menacraftSourceUrl) payload.menacraft_source_url = menacraftSourceUrl
      return res.status(r.status).json(payload)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Erreur serveur'
      return res.status(502).json({ error: msg })
    }
  }

  if (!winstonKey) {
    return res.status(500).json({
      error: 'Clé Winston AI manquante. Ajoute WINSTON_API_KEY dans .env (voir .env.example).',
    })
  }

  const language = normalizeWinstonLanguage(req.body?.language)

  try {
    const { text: textForWinston, wasPadded } = padTextForWinstonApi(text)
    const r = await postWinstonAiContentDetection(textForWinston, language)
    const payload = envelopeWinston(r)
    if (wasPadded) {
      payload.menacraft_winston_text_padded = true
    }
    if (menacraftSourceUrl) payload.menacraft_source_url = menacraftSourceUrl
    return res.status(r.status).json(payload)
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Erreur serveur'
    return res.status(502).json({ error: msg })
  }
})

/** Route dédiée voix : jamais Sightengine (évite tout mélange avec image/vidéo). */
app.post('/api/analyze-audio', upload.single('file'), async (req, res) => {
  const file = req.file
  const resembleUrl = String(req.body?.resemble_url ?? '').trim()
  if (!file?.buffer && !resembleUrl) {
    return res.status(400).json({
      error:
        'Fichier audio (file) ou URL Resemble (resemble_url, HTTPS public) requis.',
    })
  }
  try {
    return await handleAudioVoiceAnalysis(req, res, file || null)
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Erreur serveur'
    return res.status(502).json({ error: msg })
  }
})

app.post('/api/analyze', upload.single('file'), async (req, res) => {
  const file = req.file
  const declaredKind = String(req.body?.kind || 'image').trim()
  const mime = (file?.mimetype || '').toLowerCase()
  const resembleUrl = String(req.body?.resemble_url ?? '').trim()
  const isAudio = mime.startsWith('audio/') || declaredKind === 'audio'

  if (isAudio) {
    if (!file?.buffer && !resembleUrl) {
      return res.status(400).json({
        error:
          'Pour la voix : envoie un fichier (file) ou une URL HTTPS publique pour Resemble (resemble_url).',
      })
    }
    try {
      return await handleAudioVoiceAnalysis(req, res, file || null)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Erreur serveur'
      return res.status(502).json({ error: msg })
    }
  }

  const mediaUrlRaw = String(req.body?.media_url ?? req.body?.mediaUrl ?? '').trim()
  let workBuffer = file?.buffer
  let workMime = (file?.mimetype || '').toLowerCase()
  let workName = file?.originalname || null
  let fetchedMediaUrl = null

  if (!workBuffer) {
    if (!mediaUrlRaw) {
      return res.status(400).json({
        error: 'Aucun fichier reçu (champ file) ou indiquez media_url (URL https publique image ou vidéo).',
      })
    }
    const parsed = parsePublicHttpUrl(mediaUrlRaw)
    if ('error' in parsed && parsed.error) {
      return res.status(400).json({ error: parsed.error })
    }
    const kindForFetch = declaredKind || 'image'
    const maxBytes = kindForFetch === 'video' ? 150 * 1024 * 1024 : 25 * 1024 * 1024
    let fr
    try {
      fr = await fetchUrlAsBuffer(parsed.href, { maxBytes })
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Échec du téléchargement.'
      return res.status(502).json({ error: msg })
    }
    if (!fr.ok) {
      return res.status(fr.status >= 400 && fr.status < 600 ? fr.status : 502).json({
        error: fr.error || 'Échec du téléchargement.',
      })
    }
    workBuffer = fr.buffer
    workMime = fr.contentType || workMime
    const pathTail = parsed.url.pathname.split('/').filter(Boolean).pop() || ''
    workName = pathTail || (kindForFetch === 'video' ? 'from-url.webm' : 'from-url.jpg')
    fetchedMediaUrl = mediaUrlRaw

    if (kindForFetch === 'image' && workMime && !workMime.startsWith('image/')) {
      return res.status(415).json({
        error: `L’URL ne pointe pas vers une image reconnue (Content-Type : ${workMime}).`,
        menacraft_fetched_media_url: mediaUrlRaw,
      })
    }
    if (kindForFetch === 'video' && workMime && !workMime.startsWith('video/')) {
      return res.status(415).json({
        error: `L’URL ne pointe pas vers une vidéo reconnue (Content-Type : ${workMime}).`,
        menacraft_fetched_media_url: mediaUrlRaw,
      })
    }
  }

  const kind = declaredKind || 'image'

  if (!user || !secret) {
    return res.status(500).json({
      error: 'Clés Sightengine manquantes. Crée un fichier .env avec SIGHTENGINE_API_USER et SIGHTENGINE_API_SECRET (voir .env.example).',
    })
  }

  try {
    const models = normalizeSightengineModels(req.body?.sightengine_models ?? req.body?.sightengineModels)

    const urlExtras = fetchedMediaUrl
      ? {
          menacraft_note:
            'Média téléchargé depuis media_url sur le serveur Verifyk, puis même pipeline Sightengine que pour un fichier joint.',
          menacraft_fetched_media_url: fetchedMediaUrl,
        }
      : {}

    if (kind === 'image') {
      const { httpStatus, data } = await runImageApiCheck(
        workBuffer,
        {
          filename: workName || 'upload.jpg',
          contentType: workMime || 'application/octet-stream',
        },
        urlExtras,
        models,
      )
      return res.status(httpStatus).json({
        ...data,
        menacraft_provider: 'sightengine',
        menacraft_client_filename: file?.originalname || null,
        menacraft_analyze_kind: 'image',
      })
    }

    if (kind === 'video') {
      // 1) Frame vidéo (FFmpeg, plusieurs stratégies)  2) Même API image (check.json)
      let frame
      try {
        frame = await extractFrameFromVideo(workBuffer, {
          mimetype: workMime || undefined,
          originalname: workName || undefined,
        })
      } catch (e) {
        console.error('[menacraft] ffmpeg:', e)
        return res.status(422).json({
          error:
            'Impossible d’extraire une image depuis la vidéo. Si vous voyez « spawn EFTYPE », le binaire FFmpeg npm est invalide sur Windows : installez FFmpeg (winget install Gyan.FFmpeg) ou définissez FFMPEG_PATH dans .env.',
          detail: e instanceof Error ? e.message : String(e),
        })
      }

      const videoNote = fetchedMediaUrl
        ? 'Vidéo (URL) : téléchargée côté serveur, frame extraite (≈ 1 s, sinon début), puis POST /1.0/check.json.'
        : 'Vidéo : frame extraite (≈ 1 s, sinon début), puis même requête que « Image » → POST /1.0/check.json (modèles selon la requête).'

      const { httpStatus, data } = await runImageApiCheck(
        frame.buffer,
        {
          filename: frame.filename,
          contentType: frame.contentType,
        },
        {
          ...urlExtras,
          menacraft_note: fetchedMediaUrl ? `${videoNote} ${urlExtras.menacraft_note || ''}`.trim() : videoNote,
          menacraft_video_mode: 'frame_then_image_api',
        },
        models,
      )
      return res.status(httpStatus).json({
        ...data,
        menacraft_provider: 'sightengine',
        menacraft_client_filename: file?.originalname || null,
        menacraft_analyze_kind: 'video',
      })
    }

    return res.status(400).json({ error: 'Type inconnu pour cette route. Utilise image ou video (la voix : POST /api/analyze-audio).' })
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Erreur serveur'
    return res.status(502).json({ error: msg })
  }
})

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    hasKeys: Boolean(user && secret),
    hasWinston: Boolean(winstonKey),
    hasPangram: Boolean(pangramKey),
    hasResemble: Boolean(resembleToken),
    hasTranscription: transcriptionConfigured,
  })
})

const server = app.listen(port, () => {
  console.log(`[menacraft-api] http://localhost:${port}`)
})
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(
      `[menacraft-api] Le port ${port} est déjà utilisé. Ferme l’autre instance (ou un vieux terminal), ou change API_PORT dans .env pour l’aligner avec le proxy Vite.`,
    )
  }
  process.exit(1)
})
