import axios from 'axios'

const DEFAULT_URL = 'https://text.api.pangramlabs.com/v3'

export async function postPangramTextDetect(text, apiKey) {
  const url = (process.env.PANGRAM_TEXT_API_URL || DEFAULT_URL).trim() || DEFAULT_URL
  return axios.post(
    url,
    { text },
    {
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
      },
      validateStatus: () => true,
      timeout: 120_000,
    },
  )
}

export function envelopePangramResponse(r, noteOverride) {
  const data = r.data
  const base =
    data && typeof data === 'object' && !Array.isArray(data)
      ? data
      : { menacraft_non_json: typeof data === 'string' ? data.slice(0, 2000) : String(data) }
  return {
    ...base,
    menacraft_provider: 'pangram',
    menacraft_note:
      noteOverride ??
      'Pangram Labs — détection IA sur texte (POST JSON, en-tête x-api-key). Voir réponse brute pour headline, fractions et segments.',
  }
}
