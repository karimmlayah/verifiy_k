export interface ScoreRow {
  key: string
  label: string
  score: number
  percent: number
}

const LABELS: Record<string, string> = {
  ai_generated: 'Contenu généré par IA (genai)',
  deepfake: 'Deepfake / manipulation de visage',
  ai_generated_video: 'Vidéo générée par IA',
  ai_generated_music: 'Audio / musique générée par IA',
}

function pct(n: number) {
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 10
}

function formatApiTimestamp(raw: unknown): string | null {
  if (raw == null) return null
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 2e10 ? raw * 1000 : raw
    const d = new Date(ms)
    if (Number.isNaN(d.getTime())) return null
    const dd = String(d.getUTCDate()).padStart(2, '0')
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
    const yyyy = d.getUTCFullYear()
    const hh = String(d.getUTCHours()).padStart(2, '0')
    const min = String(d.getUTCMinutes()).padStart(2, '0')
    return `${dd}/${mm}/${yyyy} ${hh}:${min} UTC`
  }
  if (typeof raw === 'string' && raw.trim()) {
    const d = new Date(raw)
    if (!Number.isNaN(d.getTime())) {
      const dd = String(d.getUTCDate()).padStart(2, '0')
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
      const yyyy = d.getUTCFullYear()
      const hh = String(d.getUTCHours()).padStart(2, '0')
      const min = String(d.getUTCMinutes()).padStart(2, '0')
      return `${dd}/${mm}/${yyyy} ${hh}:${min} UTC`
    }
    return raw.trim()
  }
  return null
}

export type SightengineInsights = {
  maxPercent: number
  minPercent: number
  spread: number
  dominantLabel: string
  dominantPercent: number
  bandKey: 'very_low' | 'low' | 'moderate' | 'high' | 'very_high'
  bandTitle: string
  bandSummary: string
  dominantLine: string
  spreadLine: string
}

/** Niveau d’indice aligné sur les cartes « pourquoi » (seuils Sightengine / Verifyk). */
export function sightengineTierLabel(percent: number): string {
  if (percent >= 65) return 'Indice fort'
  if (percent >= 35) return 'Indice modéré'
  return 'Indice faible ou nul'
}

export function buildSightengineInsights(rows: ScoreRow[]): SightengineInsights | null {
  if (!rows.length) return null
  const maxPercent = Math.max(...rows.map((r) => r.percent))
  const minPercent = Math.min(...rows.map((r) => r.percent))
  const spread = Math.round((maxPercent - minPercent) * 10) / 10
  const dominant = rows.reduce((a, b) => (a.percent >= b.percent ? a : b))

  let bandKey: SightengineInsights['bandKey']
  let bandTitle: string
  let bandSummary: string
  if (maxPercent >= 72) {
    bandKey = 'very_high'
    bandTitle = 'Niveau global : élevé'
    bandSummary =
      'Au moins un score dépasse un seuil élevé côté Verifyk — à interpréter comme signal statistique (pas une preuve) et à croiser avec d’autres sources.'
  } else if (maxPercent >= 38) {
    bandKey = 'moderate'
    bandTitle = 'Niveau global : modéré'
    bandSummary =
      'Les probabilités se situent dans une zone intermédiaire : le modèle n’est ni totalement rassurant ni catégorique — prudence et contexte.'
  } else if (maxPercent >= 15) {
    bandKey = 'low'
    bandTitle = 'Niveau global : faible'
    bandSummary = 'Les scores restent relativement bas : indices limités pour genai / deepfake sur ce média selon Sightengine.'
  } else {
    bandKey = 'very_low'
    bandTitle = 'Niveau global : très faible'
    bandSummary =
      'Les deux signaux sont bas : peu d’indices côté Sightengine sur cette image (ou cette frame vidéo) pour genai et deepfake.'
  }

  const dominantLine = `Signal le plus élevé : ${dominant.label} (${dominant.percent} %).`
  const spreadLine =
    rows.length > 1
      ? `Écart entre le score max. et le min. : ${spread} point${spread === 1 ? '' : 's'} — ${
          spread < 8 ? 'les modèles pointent vers le même ordre de grandeur.' : 'un signal ressort nettement plus que l’autre.'
        }`
      : ''

  return {
    maxPercent,
    minPercent,
    spread,
    dominantLabel: dominant.label,
    dominantPercent: dominant.percent,
    bandKey,
    bandTitle,
    bandSummary,
    dominantLine,
    spreadLine,
  }
}

export function isSightengineResult(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false
  const o = data as Record<string, unknown>
  if (o.menacraft_provider === 'sightengine') return true
  if (o.menacraft_provider) return false
  if (o.status !== 'success') return false
  const t = o.type
  if (!t || typeof t !== 'object') return false
  return Object.values(t as Record<string, unknown>).some((v) => typeof v === 'number')
}

export type SightengineSummary = {
  ok: boolean
  rows: ScoreRow[]
  errorMessage?: string
  requestId?: string
  apiSubmittedAt: string | null
  mediaId: string | null
  mediaWidth: number | null
  mediaHeight: number | null
  clientFilename: string | null
  analyzeKind: 'image' | 'video' | null
  modelsRequested: string | null
  insights: SightengineInsights | null
}

export function summarizeSightengine(data: unknown): SightengineSummary {
  if (!data || typeof data !== 'object') {
    return {
      ok: false,
      rows: [],
      errorMessage: 'Réponse vide ou invalide.',
      apiSubmittedAt: null,
      mediaId: null,
      mediaWidth: null,
      mediaHeight: null,
      clientFilename: null,
      analyzeKind: null,
      modelsRequested: null,
      insights: null,
    }
  }

  const o = data as Record<string, unknown>
  const req = o.request as Record<string, unknown> | undefined
  const requestId = typeof req?.id === 'string' ? req.id : undefined
  const apiSubmittedAt = formatApiTimestamp(req?.timestamp)

  const media = o.media && typeof o.media === 'object' ? (o.media as Record<string, unknown>) : null
  const mediaId = typeof media?.id === 'string' ? media.id : null
  const mediaWidth = typeof media?.width === 'number' ? media.width : null
  const mediaHeight = typeof media?.height === 'number' ? media.height : null

  const clientFilename =
    typeof o.menacraft_client_filename === 'string' && o.menacraft_client_filename.trim()
      ? o.menacraft_client_filename.trim()
      : null
  const ak = o.menacraft_analyze_kind
  const analyzeKind = ak === 'image' || ak === 'video' ? ak : null

  if (o.status === 'failure') {
    const err = o.error as Record<string, unknown> | string | undefined
    let msg: string
    if (typeof err === 'string') {
      msg = err
    } else if (err && typeof err === 'object' && typeof err.message === 'string') {
      msg = err.message
    } else if (err && typeof err === 'object') {
      try {
        msg = JSON.stringify(err)
      } catch {
        msg = 'Analyse refusée par l’API.'
      }
    } else {
      msg = 'Analyse refusée par l’API.'
    }
    return {
      ok: false,
      rows: [],
      errorMessage: msg,
      requestId,
      apiSubmittedAt,
      mediaId,
      mediaWidth,
      mediaHeight,
      clientFilename,
      analyzeKind,
      modelsRequested: null,
      insights: null,
    }
  }

  const typeObj = o.type
  const rows: ScoreRow[] = []
  if (typeObj && typeof typeObj === 'object') {
    for (const [key, val] of Object.entries(typeObj)) {
      if (typeof val === 'number') {
        rows.push({
          key,
          label: LABELS[key] ?? key.replace(/_/g, ' '),
          score: val,
          percent: pct(val),
        })
      }
    }
  }

  const ok = o.status === 'success'
  const insights = ok && rows.length > 0 ? buildSightengineInsights(rows) : null

  const modelsFromApi =
    typeof o.menacraft_sightengine_models === 'string' && o.menacraft_sightengine_models.trim()
      ? o.menacraft_sightengine_models.trim()
      : null

  return {
    ok,
    rows,
    requestId,
    apiSubmittedAt,
    mediaId,
    mediaWidth,
    mediaHeight,
    clientFilename,
    analyzeKind,
    modelsRequested: modelsFromApi
      ? `${modelsFromApi} (POST /1.0/check.json)`
      : 'genai, deepfake (POST /1.0/check.json)',
    insights,
  }
}

/** Phrase « pourquoi » pour une ligne de score Sightengine (IA explicable). */
export function explainSightengineRow(row: ScoreRow): string {
  const tier =
    row.percent >= 65 ? 'indice fort' : row.percent >= 35 ? 'indice modéré' : 'indice faible ou nul'
  return `${row.label} : ${row.percent} % — ${tier} selon Sightengine (probabilité modèle, pas une preuve).`
}

/** Légende résultat image / vidéo (même idée que Winston / Pangram). */
export const SIGHTENGINE_RESULT_LEGEND: { title: string; body: string }[] = [
  {
    title: 'Contenu généré par IA (genai)',
    body:
      'Score Sightengine sur la probabilité que l’image (ou la frame vidéo) soit issue d’une génération IA. Plus c’est élevé, plus le modèle est confiant — à croiser avec le contexte.',
  },
  {
    title: 'Deepfake / visage',
    body:
      'Estimation de manipulation ou de visage synthétique. Un score bas ne garantit pas l’authenticité ; un score élevé mérite vigilance.',
  },
  {
    title: 'Vidéo = une frame',
    body:
      'Verifyk extrait une image représentative puis applique la même API que pour une photo. Le résultat ne couvre pas toute la durée de la vidéo.',
  },
  {
    title: 'Indices supplémentaires (Verifyk)',
    body:
      'Le bloc « Indices Sightengine » résume le niveau global, le signal dominant, l’écart entre genai et deepfake, et le contexte technique (fichier, requête). Pas d’heatmap ni de localisation de forgery : ceux-ci ne font pas partie de ce flux API.',
  },
]
