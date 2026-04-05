export function isPangramResult(data: unknown): boolean {
  return Boolean(
    data && typeof data === 'object' && (data as { menacraft_provider?: string }).menacraft_provider === 'pangram',
  )
}

export type PangramSummary = {
  headline: string | null
  predictionShort: string | null
  prediction: string | null
  fractionAi: number | null
  fractionHuman: number | null
  fractionAiAssisted: number | null
  version: string | null
}

export function summarizePangram(data: unknown): PangramSummary | null {
  if (!isPangramResult(data)) return null
  const o = data as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return {
    headline: typeof o.headline === 'string' ? o.headline : null,
    predictionShort: typeof o.prediction_short === 'string' ? o.prediction_short : null,
    prediction: typeof o.prediction === 'string' ? o.prediction : null,
    fractionAi: num(o.fraction_ai),
    fractionHuman: num(o.fraction_human),
    fractionAiAssisted: num(o.fraction_ai_assisted),
    version: typeof o.version === 'string' ? o.version : null,
  }
}

export function pangramVerdict(p: PangramSummary): { label: string; tone: 'ok' | 'mid' | 'alert' } {
  const short = (p.predictionShort || '').toLowerCase()
  if (short.includes('human') && !short.includes('ai')) return { label: p.predictionShort || 'Humain', tone: 'ok' }
  if (short.includes('mixed')) return { label: p.predictionShort || 'Mixte', tone: 'mid' }
  if (short.includes('ai')) return { label: p.predictionShort || 'IA', tone: 'alert' }
  if (p.fractionHuman != null && p.fractionHuman >= 0.55) return { label: 'Plutôt humain', tone: 'ok' }
  if (p.fractionAi != null && p.fractionAi >= 0.55) return { label: 'Plutôt IA', tone: 'alert' }
  return { label: p.predictionShort || p.headline || 'Indécis', tone: 'mid' }
}

/** Légende onglet texte lorsque le fournisseur est Pangram. */
export type PangramWindowRow = {
  label: string | null
  confidence: string | null
  textPreview: string | null
  startIndex: number | null
  endIndex: number | null
}

/** Segments « suspects » renvoyés par Pangram (localisation dans le texte). */
export function extractPangramWindows(data: unknown): PangramWindowRow[] {
  if (!isPangramResult(data)) return []
  const o = data as Record<string, unknown>
  const raw = o.windows
  if (!Array.isArray(raw)) return []
  const rows: PangramWindowRow[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const w = item as Record<string, unknown>
    const text = typeof w.text === 'string' ? w.text : null
    const preview =
      text && text.length > 200 ? `${text.slice(0, 200).trim()}…` : text
    const si = w.start_index
    const ei = w.end_index
    rows.push({
      label: typeof w.label === 'string' ? w.label : null,
      confidence: typeof w.confidence === 'string' ? w.confidence : null,
      textPreview: preview,
      startIndex: typeof si === 'number' && Number.isFinite(si) ? si : null,
      endIndex: typeof ei === 'number' && Number.isFinite(ei) ? ei : null,
    })
  }
  return rows
}

export const PANGRAM_RESULT_LEGEND: { title: string; body: string }[] = [
  {
    title: 'prediction_short / headline',
    body:
      'Libellés renvoyés par Pangram (ex. Human, AI, Mixed). Ce sont des estimations statistiques sur le passage, pas une preuve.',
  },
  {
    title: 'fraction_human / fraction_ai / fraction_ai_assisted',
    body:
      'Parts entre 0 et 1 attribuées par le modèle à du texte humain, généré par IA, ou assisté par IA. La somme peut ne pas faire 1 selon la version API.',
  },
  {
    title: 'windows (si présent)',
    body:
      'Segments du texte avec scores et indices de caractères : utile pour localiser les passages les plus « IA » dans le JSON brut.',
  },
]
