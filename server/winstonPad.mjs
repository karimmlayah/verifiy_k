/** Exigence documentée côté Winston (~300 caractères) ; le comptage réel peut être plus strict. */
export const WINSTON_API_MIN_CHARS = 300
const MAX_SEND = 150_000

let cachedPadTarget = null

/** Cible d’envoi (car. JS) : au-dessus de 300 pour absorber les écarts de comptage API. Résolu à l’appel (après loadProjectEnv). */
export function getWinstonPadTarget() {
  if (cachedPadTarget != null) return cachedPadTarget
  const raw = Number.parseInt(process.env.WINSTON_PAD_TARGET || '', 10)
  const n = Number.isFinite(raw) ? raw : 420
  cachedPadTarget = Math.min(MAX_SEND, Math.max(301, n))
  return cachedPadTarget
}

/**
 * Duplique le texte avec un séparateur jusqu’à atteindre targetLen, sans dépasser MAX_SEND.
 * @returns {{ text: string, wasPadded: boolean }}
 */
export function padTextForWinstonApi(text, targetLen) {
  const target = targetLen ?? getWinstonPadTarget()
  const base = typeof text === 'string' ? text.trim() : ''
  if (base.length === 0) return { text: base, wasPadded: false }
  if (base.length >= target) {
    return { text: base.length > MAX_SEND ? base.slice(0, MAX_SEND) : base, wasPadded: false }
  }
  const sep = '\n\n---\n\n'
  let out = base
  let safety = 0
  while (out.length < target && safety < 500) {
    out += sep + base
    safety++
  }
  if (out.length < target) {
    const need = Math.min(target - out.length, MAX_SEND - out.length)
    if (need > 0) out += '\n' + '.'.repeat(need)
  }
  if (out.length > MAX_SEND) out = out.slice(0, MAX_SEND)
  return { text: out, wasPadded: true }
}
