/** Normalise toute erreur API en texte affichable (évite de rendre un objet dans React). */
export function formatUserFacingError(input: unknown): string {
  if (input == null) return 'Erreur inconnue.'
  if (typeof input === 'string') return input
  if (typeof input === 'number' || typeof input === 'boolean') return String(input)

  if (typeof input === 'object') {
    const o = input as Record<string, unknown>
    if (typeof o.message === 'string') return o.message
    if (typeof o.description === 'string') return o.description
    if (typeof o.error === 'string') return o.error
    if (o.error && typeof o.error === 'object') {
      const inner = o.error as Record<string, unknown>
      if (typeof inner.message === 'string') return inner.message
    }
    try {
      return JSON.stringify(input)
    } catch {
      return 'Erreur non affichable.'
    }
  }

  return String(input)
}

/** Contexte français pour les erreurs Sightengine fréquentes (quota / plan). */
export function explainApiError(text: string): string {
  const raw = text.trim()
  if (!raw) return raw
  if (/simultaneous video streams|maximum number of simultaneous video/i.test(raw)) {
    return `${raw}

— Cette erreur vient de l’API vidéo Sightengine (quota « streams » sur le compte), pas du nombre de fichiers envoyés. Verifyk analyse les vidéos via une frame extraite + API image : redémarre l’API (npm run dev) après npm install.`
  }
  return raw
}
