import FormData from 'form-data'
import axios from 'axios'

const GROQ_TRANSCRIPTIONS_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
const OPENAI_TRANSCRIPTIONS_URL = 'https://api.openai.com/v1/audio/transcriptions'

function hfInferenceUrl(model) {
  const m = (model || 'openai/whisper-large-v3').trim()
  return `https://api-inference.huggingface.co/models/${m}`
}

function extractOpenAiStyleError(data, fallback) {
  if (!data || typeof data !== 'object') return fallback
  const er = data.error
  if (typeof er === 'string') return er
  if (er && typeof er === 'object' && typeof er.message === 'string') return er.message
  return fallback
}

function extractHfText(data) {
  if (!data) return ''
  if (typeof data === 'string') return data.trim()
  if (typeof data.text === 'string') return data.text.trim()
  if (Array.isArray(data) && data[0] && typeof data[0].text === 'string') return data[0].text.trim()
  if (data.chunks && Array.isArray(data.chunks) && typeof data.chunks[0]?.text === 'string') {
    return data.chunks.map((c) => c.text).join(' ').trim()
  }
  return ''
}

/**
 * @param {Buffer} buffer
 * @param {{ filename?: string, contentType?: string, language?: string }} opts
 * @returns {Promise<{ ok: true, text: string, provider: string } | { ok: false, error: string, status: number, raw?: unknown }>}
 */
async function transcribeGroq(buffer, opts) {
  const key = (process.env.GROQ_API_KEY || '').trim()
  if (!key) return { ok: false, error: 'GROQ_API_KEY manquante', status: 500 }

  const filename = opts.filename || 'audio.mp3'
  const contentType = opts.contentType || 'application/octet-stream'
  const model = (process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3').trim()

  const form = new FormData()
  form.append('file', buffer, { filename, contentType })
  form.append('model', model)
  const lang = typeof opts.language === 'string' ? opts.language.trim() : ''
  if (lang && lang !== 'auto') {
    form.append('language', lang)
  }

  const r = await axios.post(GROQ_TRANSCRIPTIONS_URL, form, {
    headers: { ...form.getHeaders(), Authorization: `Bearer ${key}` },
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    validateStatus: () => true,
    timeout: 120_000,
  })

  if (r.status !== 200) {
    const msg = extractOpenAiStyleError(r.data, `Groq HTTP ${r.status}`)
    return { ok: false, error: msg, status: r.status === 401 || r.status === 403 ? r.status : 502, raw: r.data }
  }

  const text = typeof r.data?.text === 'string' ? r.data.text.trim() : ''
  return { ok: true, text, provider: 'groq' }
}

/**
 * @param {Buffer} buffer
 * @param {{ filename?: string, contentType?: string, language?: string }} opts
 */
async function transcribeOpenAI(buffer, opts) {
  const key = (process.env.OPENAI_API_KEY || '').trim()
  if (!key) return { ok: false, error: 'OPENAI_API_KEY manquante', status: 500 }

  const filename = opts.filename || 'audio.mp3'
  const contentType = opts.contentType || 'application/octet-stream'
  const model = (process.env.OPENAI_WHISPER_MODEL || 'whisper-1').trim()

  const form = new FormData()
  form.append('file', buffer, { filename, contentType })
  form.append('model', model)
  const lang = typeof opts.language === 'string' ? opts.language.trim() : ''
  if (lang && lang !== 'auto') {
    form.append('language', lang)
  }

  const r = await axios.post(OPENAI_TRANSCRIPTIONS_URL, form, {
    headers: { ...form.getHeaders(), Authorization: `Bearer ${key}` },
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    validateStatus: () => true,
    timeout: 120_000,
  })

  if (r.status !== 200) {
    const msg = extractOpenAiStyleError(r.data, `OpenAI HTTP ${r.status}`)
    return { ok: false, error: msg, status: r.status === 401 || r.status === 403 ? r.status : 502, raw: r.data }
  }

  const text = typeof r.data?.text === 'string' ? r.data.text.trim() : ''
  return { ok: true, text, provider: 'openai' }
}

/**
 * @param {Buffer} buffer
 * @param {{ filename?: string, contentType?: string, language?: string }} opts
 */
async function transcribeHuggingFace(buffer, opts) {
  const token = (process.env.HUGGINGFACE_API_TOKEN || '').trim()
  if (!token) return { ok: false, error: 'HUGGINGFACE_API_TOKEN manquant', status: 500 }

  const model = (process.env.HF_WHISPER_MODEL || 'openai/whisper-large-v3').trim()
  const url = process.env.HF_INFERENCE_URL?.trim() || hfInferenceUrl(model)
  const contentType = opts.contentType || 'application/octet-stream'

  const r = await axios.post(url, buffer, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': contentType,
    },
    validateStatus: () => true,
    timeout: 120_000,
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
  })

  if (r.status === 503) {
    return {
      ok: false,
      error:
        'Hugging Face : modèle en cours de chargement (HTTP 503). Réessaie dans 30–60 secondes, ou choisis un modèle plus petit via HF_WHISPER_MODEL (ex. openai/whisper-base).',
      status: 503,
      raw: r.data,
    }
  }

  if (r.status !== 200) {
    const msg =
      typeof r.data?.error === 'string'
        ? r.data.error
        : extractOpenAiStyleError(r.data, `Hugging Face HTTP ${r.status}`)
    return { ok: false, error: msg, status: r.status === 401 || r.status === 403 ? r.status : 502, raw: r.data }
  }

  const text = extractHfText(r.data)
  return { ok: true, text, provider: 'huggingface' }
}

/**
 * Choisit le backend selon TRANSCRIPTION_PROVIDER ou la première clé disponible : Groq → Hugging Face → OpenAI.
 * @param {Buffer} buffer
 * @param {{ filename?: string, contentType?: string, language?: string }} opts
 */
export async function transcribeAudioBuffer(buffer, opts = {}) {
  const forced = (process.env.TRANSCRIPTION_PROVIDER || '').trim().toLowerCase()
  const hasGroq = Boolean((process.env.GROQ_API_KEY || '').trim())
  const hasOpenai = Boolean((process.env.OPENAI_API_KEY || '').trim())
  const hasHf = Boolean((process.env.HUGGINGFACE_API_TOKEN || '').trim())

  const help =
    'Configure au moins une clé dans .env : GROQ_API_KEY (recommandé, console.groq.com), ou HUGGINGFACE_API_TOKEN (huggingface.co), ou OPENAI_API_KEY — puis relance l’API.'

  const run = async (name) => {
    if (name === 'groq') return transcribeGroq(buffer, opts)
    if (name === 'huggingface' || name === 'hf') return transcribeHuggingFace(buffer, opts)
    if (name === 'openai') return transcribeOpenAI(buffer, opts)
    return { ok: false, error: `TRANSCRIPTION_PROVIDER inconnu : ${name}`, status: 500 }
  }

  try {
    if (forced) {
      const out = await run(forced)
      if (!out.ok && out.status === 500 && out.error?.includes('manquant')) {
        return { ...out, error: `${out.error} ${help}` }
      }
      return out
    }

    if (hasGroq) {
      const out = await transcribeGroq(buffer, opts)
      if (out.ok) return out
      if (hasHf) {
        const second = await transcribeHuggingFace(buffer, opts)
        if (second.ok) return second
      }
      if (hasOpenai) {
        const third = await transcribeOpenAI(buffer, opts)
        if (third.ok) return third
      }
      return { ...out, error: `${out.error} (aucun autre fournisseur configuré). ${help}` }
    }

    if (hasHf) {
      const out = await transcribeHuggingFace(buffer, opts)
      if (out.ok) return out
      if (hasOpenai) {
        const second = await transcribeOpenAI(buffer, opts)
        if (second.ok) return second
      }
      return { ...out, error: `${out.error} ${help}` }
    }

    if (hasOpenai) {
      return transcribeOpenAI(buffer, opts)
    }

    return {
      ok: false,
      error: `Aucun service de transcription configuré. ${help}`,
      status: 500,
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Erreur réseau (transcription)'
    return { ok: false, error: msg, status: 502 }
  }
}

export function hasAnyTranscriptionProvider() {
  return Boolean(
    (process.env.GROQ_API_KEY || '').trim() ||
      (process.env.HUGGINGFACE_API_TOKEN || '').trim() ||
      (process.env.OPENAI_API_KEY || '').trim(),
  )
}
