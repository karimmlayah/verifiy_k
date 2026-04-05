/** Aligné sur la doc Winston POST /v2/ai-content-detection (champ language). */
export const WINSTON_LANGUAGE_CODES = new Set([
  'auto',
  'en',
  'fr',
  'es',
  'pt',
  'nl',
  'de',
  'pl',
  'it',
  'ro',
  'id',
  'tl',
  'ru',
  'bg',
  'zh',
])

export function normalizeWinstonLanguage(value) {
  const s = typeof value === 'string' ? value.trim() : ''
  if (!s || !WINSTON_LANGUAGE_CODES.has(s)) return 'auto'
  return s
}
