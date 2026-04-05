import axios from 'axios'

const RESEMBLE_DETECT_URL = 'https://app.resemble.ai/api/v2/detect'

/**
 * Détection deepfake Resemble — le média doit être une URL HTTPS **publique** (Resemble télécharge le fichier).
 * @see https://docs.resemble.ai/detect/create
 */
export async function postResembleDeepfakeDetect(mediaUrl) {
  const token = (process.env.RESEMBLE_API_TOKEN || '').trim()
  if (!token) {
    throw new Error('RESEMBLE_API_TOKEN manquant')
  }
  const style = (process.env.RESEMBLE_AUTH_STYLE || 'bearer').toLowerCase()
  const authorization = style === 'token' ? `Token ${token}` : `Bearer ${token}`

  const zeroRetention =
    process.env.RESEMBLE_ZERO_RETENTION === '1' ||
    process.env.RESEMBLE_ZERO_RETENTION === 'true' ||
    process.env.RESEMBLE_PRIVACY_MODE === '1' ||
    process.env.RESEMBLE_PRIVACY_MODE === 'true'

  const intelligence =
    process.env.RESEMBLE_INTELLIGENCE === '1' || process.env.RESEMBLE_INTELLIGENCE === 'true'

  const body = {
    url: mediaUrl,
    zero_retention_mode: zeroRetention,
  }
  if (intelligence) body.intelligence = true

  const headers = {
    Authorization: authorization,
    'Content-Type': 'application/json',
  }
  if (process.env.RESEMBLE_PREFER_WAIT !== '0' && process.env.RESEMBLE_PREFER_WAIT !== 'false') {
    headers.Prefer = 'wait'
  }

  return axios.post(RESEMBLE_DETECT_URL, body, {
    headers,
    validateStatus: () => true,
    timeout: Number(process.env.RESEMBLE_TIMEOUT_MS || 300_000),
  })
}

export function envelopeResemble(r, extraNote = '') {
  const base = r.data && typeof r.data === 'object' ? r.data : {}
  const privacy =
    process.env.RESEMBLE_ZERO_RETENTION === '1' ||
    process.env.RESEMBLE_ZERO_RETENTION === 'true' ||
    process.env.RESEMBLE_PRIVACY_MODE === '1' ||
    process.env.RESEMBLE_PRIVACY_MODE === 'true'
  const note =
    `Resemble AI — POST /api/v2/detect (JSON), URL publique HTTPS, ${privacy ? 'zero_retention_mode actif (équivalent privacy).' : 'pense à activer RESEMBLE_ZERO_RETENTION=true pour limiter la rétention.'} Auth : ${(process.env.RESEMBLE_AUTH_STYLE || 'bearer').toLowerCase() === 'token' ? 'Token' : 'Bearer'}.` +
    (extraNote ? ` ${extraNote}` : '')
  return {
    ...base,
    menacraft_provider: 'resemble',
    menacraft_note: note,
  }
}
