export function isResembleResult(data: unknown): boolean {
  return Boolean(
    data && typeof data === 'object' && (data as { menacraft_provider?: string }).menacraft_provider === 'resemble',
  )
}

export type ResembleSummary = {
  uuid: string | null
  status: string | null
  mediaType: string | null
  label: string | null
  aggregatedScore: string | null
  consistency: string | null
  intelligenceSnippet: string | null
  success: boolean | null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null
}

export function summarizeResemble(data: unknown): ResembleSummary | null {
  if (!isResembleResult(data)) return null
  const o = data as Record<string, unknown>
  const item = o.item && typeof o.item === 'object' ? (o.item as Record<string, unknown>) : null
  const metrics =
    item?.metrics && typeof item.metrics === 'object' ? (item.metrics as Record<string, unknown>) : null
  const intel =
    item?.intelligence && typeof item.intelligence === 'object'
      ? (item.intelligence as Record<string, unknown>)
      : null
  const intelDesc = intel?.description
  let intelligenceSnippet: string | null = null
  if (typeof intelDesc === 'string' && intelDesc.trim()) {
    intelligenceSnippet = intelDesc.length > 320 ? `${intelDesc.slice(0, 320)}…` : intelDesc
  }
  return {
    uuid: str(item?.uuid),
    status: str(item?.status),
    mediaType: str(item?.media_type),
    label: metrics ? str(metrics.label) : null,
    aggregatedScore: metrics ? str(metrics.aggregated_score) : null,
    consistency: metrics ? str(metrics.consistency) : null,
    intelligenceSnippet,
    success: typeof o.success === 'boolean' ? o.success : null,
  }
}

export const RESEMBLE_RESULT_LEGEND: { title: string; body: string }[] = [
  {
    title: 'URL publique obligatoire',
    body:
      'Resemble télécharge le média depuis une URL **https** accessible sans login. En local, héberge le fichier (S3, CDN, lien temporaire) ou utilise un tunnel HTTPS.',
  },
  {
    title: 'label / aggregated_score',
    body:
      'Indicateurs renvoyés par le job de détection (ex. fake / real, scores agrégés). Interprétation indicative ; voir la doc Resemble pour le détail des champs.',
  },
  {
    title: 'Prefer: wait',
    body:
      'Verifyk envoie `Prefer: wait` pour obtenir un résultat dans la même requête quand l’API le permet. Les jobs très longs peuvent encore expirer côté timeout serveur.',
  },
  {
    title: 'Confidentialité (zero_retention_mode)',
    body:
      'Équivalent au « privacy mode » : active `RESEMBLE_ZERO_RETENTION=true` ou `RESEMBLE_PRIVACY_MODE=true` dans .env pour demander la suppression côté Resemble après analyse.',
  },
]
