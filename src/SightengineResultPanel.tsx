import type { SightengineSummary } from './sightengineSummary'
import { isSightengineResult, sightengineTierLabel } from './sightengineSummary'

function bandPillClass(band: NonNullable<SightengineSummary['insights']>['bandKey']): string {
  if (band === 'very_high') return 'mc-sight-band-pill mc-sight-band-pill-alert'
  if (band === 'moderate') return 'mc-sight-band-pill mc-sight-band-pill-caution'
  return 'mc-sight-band-pill mc-sight-band-pill-ok'
}

export default function SightengineResultPanel({
  data,
  summary,
}: {
  data: unknown
  summary: SightengineSummary
}) {
  if (!isSightengineResult(data) || !summary.ok || summary.rows.length === 0) return null

  const ins = summary.insights
  const kindLabel =
    summary.analyzeKind === 'video'
      ? 'Vidéo (une frame analysée comme image)'
      : summary.analyzeKind === 'image'
        ? 'Image'
        : 'Image ou vidéo'

  const mediaParts: string[] = []
  if (summary.mediaWidth != null && summary.mediaHeight != null) {
    mediaParts.push(`${summary.mediaWidth}×${summary.mediaHeight} px`)
  }
  if (summary.mediaId) mediaParts.push(`id ${summary.mediaId}`)

  return (
    <div className="mc-sight-report" id="mc-sightengine-report-anchor">
      <div className="mc-sight-report-inner">
        <header className="mc-sight-report-header">
          <div>
            <p className="mc-sight-kicker">SIGHTENGINE · VERIFYK</p>
            <h3 className="mc-sight-title">Indices complémentaires</h3>
            <p className="mc-sight-subtitle">
              Synthèse à partir des probabilités <code className="mc-inline-code">genai</code> et{' '}
              <code className="mc-inline-code">deepfake</code> — statistiques modèle, pas une preuve d’authenticité.
            </p>
          </div>
          {ins ? <span className={bandPillClass(ins.bandKey)}>{ins.bandTitle}</span> : null}
        </header>

        {ins ? (
          <div className="mc-sight-narrative">
            <p className="mc-sight-narrative-lead">{ins.bandSummary}</p>
            <ul className="mc-sight-narrative-list">
              <li>{ins.dominantLine}</li>
              {ins.spreadLine ? <li>{ins.spreadLine}</li> : null}
              <li>
                Maximum observé : <strong>{ins.maxPercent} %</strong> · minimum : <strong>{ins.minPercent} %</strong>
              </li>
            </ul>
          </div>
        ) : null}

        <section className="mc-sight-section">
          <h4 className="mc-sight-section-title">Scores par signal</h4>
          <div className="mc-sight-panel">
            <div className="mc-sight-detect-grid">
              {summary.rows.map((row) => (
                <div key={row.key} className="mc-sight-detect-row">
                  <span className="mc-sight-detect-label">{row.key.replace(/_/g, ' ').toUpperCase()}</span>
                  <span className="mc-sight-detect-value-stack">
                    <span className="mc-sight-detect-main">
                      {row.percent % 1 === 0 ? String(row.percent) : row.percent.toFixed(1)} %
                    </span>
                    <span className="mc-sight-detect-tier">{sightengineTierLabel(row.percent)}</span>
                    <span className="mc-sight-detect-raw">Score brut API : {row.score.toFixed(4)} (0–1)</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mc-sight-section">
          <h4 className="mc-sight-section-title">Contexte technique</h4>
          <div className="mc-sight-panel">
            <div className="mc-resemble-table">
              {summary.clientFilename ? (
                <div className="mc-resemble-table-row">
                  <span className="mc-resemble-table-label">FICHIER</span>
                  <span className="mc-resemble-table-value">{summary.clientFilename}</span>
                </div>
              ) : null}
              <div className="mc-resemble-table-row">
                <span className="mc-resemble-table-label">TYPE D’ENVOI</span>
                <span className="mc-resemble-table-value">{kindLabel}</span>
              </div>
              <div className="mc-resemble-table-row">
                <span className="mc-resemble-table-label">MODÈLES</span>
                <span className="mc-resemble-table-value">{summary.modelsRequested ?? '—'}</span>
              </div>
              {summary.requestId ? (
                <div className="mc-resemble-table-row">
                  <span className="mc-resemble-table-label">ID REQUÊTE</span>
                  <span className="mc-resemble-table-value">
                    <code className="mc-inline-code">{summary.requestId}</code>
                  </span>
                </div>
              ) : null}
              {summary.apiSubmittedAt ? (
                <div className="mc-resemble-table-row">
                  <span className="mc-resemble-table-label">HORODATAGE API</span>
                  <span className="mc-resemble-table-value">{summary.apiSubmittedAt}</span>
                </div>
              ) : null}
              {mediaParts.length > 0 ? (
                <div className="mc-resemble-table-row">
                  <span className="mc-resemble-table-label">MÉDIA (SI PRÉSENT)</span>
                  <span className="mc-resemble-table-value">{mediaParts.join(' · ')}</span>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        <p className="mc-sight-footnote">
          Pas de heatmap ni de score de localisation de forgery dans ce flux : uniquement les champs renvoyés par Sightengine
          pour <code className="mc-inline-code">genai</code> et <code className="mc-inline-code">deepfake</code>. Pour un rapport
          type Resemble (image via URL publique), utilise l’onglet voix + URL Resemble.
        </p>
      </div>
    </div>
  )
}
