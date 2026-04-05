import { isPangramResult, pangramVerdict, summarizePangram, type PangramWindowRow } from './pangramSummary'
import { isResembleResult, summarizeResemble } from './resembleSummary'
import { isSightengineResult, summarizeSightengine, type ScoreRow } from './sightengineSummary'
import { isWinstonResult, summarizeWinston, winstonVerdict } from './winstonSummary'

export type Part1MediaKind = 'image' | 'video' | 'audio' | 'text'

export const JURY_SAMPLE_IMAGE_URL =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3a/Cat03.jpg/640px-Cat03.jpg'

export const JURY_SAMPLE_VIDEO_URL =
  'https://upload.wikimedia.org/wikipedia/commons/transcoded/1/1c/Cat_meowing.ogv/Cat_meowing.ogv.240p.vp9.webm'

export const JURY_EXPLAINER_LINES: string[] = [
  'Image ou vidéo : Sightengine estime des probabilités « contenu généré par IA » et « manipulation de visage » (deepfake) — pas le sens du message ni l’intention.',
  'Vidéo : une seule frame est analysée (instantané) ; le texte du post n’est pas lu ici (voir Partie 2 — CLIP, Partie 3 — source).',
  'Les pourcentages sont des indices statistiques à croiser avec le contexte : l’outil interprète et quantifie ; la décision reste humaine.',
]

function topTwoSightengineRows(rows: ScoreRow[]): [ScoreRow, ScoreRow] | [ScoreRow] | [] {
  if (!rows.length) return []
  const sorted = [...rows].sort((a, b) => b.percent - a.percent)
  if (sorted.length === 1) return [sorted[0]]
  return [sorted[0], sorted[1]]
}

/**
 * Une phrase « pourquoi ce score » à partir des champs API (sans LLM).
 */
export function buildPart1WhyOneLine(
  kind: Part1MediaKind,
  result: unknown,
  pangramWindows: PangramWindowRow[],
): string | null {
  if (!result || typeof result !== 'object') return null

  if (isSightengineResult(result) && (kind === 'image' || kind === 'video')) {
    const s = summarizeSightengine(result)
    if (!s.ok || !s.rows.length) return null
    const top = topTwoSightengineRows(s.rows)
    if (top.length === 2 && top[0] && top[1]) {
      const a = top[0]
      const b = top[1]
      return `Principaux signaux : ${a.label} (${a.percent} %) et ${b.label} (${b.percent} %) — probabilités modèle Sightengine, à croiser avec le contexte (pas une preuve).`
    }
    const solo = top[0]
    if (!solo) return null
    return `Signal principal : ${solo.label} (${solo.percent} %) — probabilité modèle Sightengine, à interpréter avec prudence.`
  }

  if (isWinstonResult(result) && (kind === 'text' || kind === 'audio')) {
    const w = summarizeWinston(result)
    if (!w) return null
    const v = winstonVerdict(w.humanScore)
    return `Indicateurs clés : score « humain » Winston à ${w.humanScore} % (${v.label}) — estimation sur le texte (transcription pour l’audio), pas sur l’authenticité vocale brute.`
  }

  if (isPangramResult(result) && kind === 'text') {
    const p = summarizePangram(result)
    if (!p) return null
    const v = pangramVerdict(p)
    const humanPct =
      p.fractionHuman != null ? Math.min(100, Math.max(0, Math.round(p.fractionHuman * 100))) : null
    const extra =
      pangramWindows[0]?.label && pangramWindows[0].label.trim()
        ? ` Segment le plus marqué côté API : « ${pangramWindows[0].label.trim()} ».`
        : ''
    if (humanPct != null) {
      return `Indicateurs clés : ${v.label} — part humaine estimée ~ ${humanPct} % (Pangram).${extra}`
    }
    const head = p.headline || p.predictionShort || p.prediction
    if (head && head.trim()) return `Indicateurs clés : ${head.trim().slice(0, 200)}${head.length > 200 ? '…' : ''}.${extra}`
    return `Indicateurs clés : ${v.label} (Pangram).${extra}`
  }

  if (isResembleResult(result) && kind === 'audio') {
    const r = summarizeResemble(result)
    if (!r) return null
    const parts = [r.label, r.aggregatedScore].filter(Boolean).join(' · ')
    if (parts) {
      return `Indicateurs clés Resemble : ${parts} — métriques du job distant sur l’URL audio (à croiser avec d’autres preuves).`
    }
    return `Analyse Resemble reçue (statut ${r.status ?? '—'}) — voir le rapport détaillé ci-dessous.`
  }

  return null
}

export function openPart1AuthenticityReport(opts: {
  kind: Part1MediaKind
  fileName: string | null
  whyLine: string | null
  resultJson: unknown
  compareJson?: unknown | null
  modelsMain?: string | null
  modelsCompare?: string | null
}): void {
  const when = new Date().toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  const jsonMain = JSON.stringify(opts.resultJson, null, 2)
  const jsonCmp =
    opts.compareJson != null ? JSON.stringify(opts.compareJson, null, 2) : null

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>Rapport authenticité média — Verifyk</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; color: #111; line-height: 1.45; }
    h1 { font-size: 1.35rem; }
    .meta { color: #444; font-size: 0.9rem; margin-bottom: 16px; }
    .why { background: #f4f6f8; padding: 12px 14px; border-radius: 8px; margin: 16px 0; }
    .lim { font-size: 0.82rem; color: #555; border-left: 3px solid #ccc; padding-left: 10px; margin: 20px 0; }
    pre { background: #fafafa; padding: 12px; overflow: auto; font-size: 0.75rem; border: 1px solid #ddd; border-radius: 6px; }
    h2 { font-size: 1rem; margin-top: 24px; }
    @media print { body { margin: 12mm; } }
  </style>
</head>
<body>
  <h1>Rapport d’authenticité média — Verifyk</h1>
  <p class="meta">Généré le ${esc(when)} · Mode : <strong>${esc(opts.kind)}</strong>${opts.fileName ? ` · Fichier : ${esc(opts.fileName)}` : ''}</p>
  ${opts.modelsMain ? `<p class="meta">Modèles Sightengine (analyse principale) : <code>${esc(opts.modelsMain)}</code></p>` : ''}
  ${opts.whyLine ? `<div class="why"><strong>Pourquoi ce score (synthèse)</strong><br/>${esc(opts.whyLine)}</div>` : ''}
  <div class="lim">
    <strong>Limites</strong> — Ce rapport ne reflète pas le sens contextuel complet ni les intentions ; il agrège des scores techniques renvoyés par les API (Sightengine, Winston, Pangram, Resemble selon le mode).
  </div>
  ${
    jsonCmp
      ? `<h2>Comparaison — ${esc(opts.modelsCompare || 'variante')}</h2>
  <p class="meta">Même fichier, autre ensemble de modèles : l’outil montre comment les signaux changent (interprétation, pas seulement blocage).</p>
  <pre>${esc(jsonCmp.slice(0, 12000))}${jsonCmp.length > 12000 ? '\n… (tronqué pour l’impression)' : ''}</pre>`
      : ''
  }
  <h2>Réponse API principale (JSON)</h2>
  <pre>${esc(jsonMain.slice(0, 16000))}${jsonMain.length > 16000 ? '\n… (tronqué pour l’impression)' : ''}</pre>
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`

  const w = window.open('', '_blank', 'noopener,noreferrer')
  if (!w) return
  w.document.write(html)
  w.document.close()
}

export async function fetchUrlAsFile(url: string, filename: string, mime?: string): Promise<File> {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`Téléchargement ${r.status} : ${url}`)
  const blob = await r.blob()
  const type = mime || blob.type || 'application/octet-stream'
  return new File([blob], filename, { type })
}
