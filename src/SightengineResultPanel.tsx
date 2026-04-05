import type { SightengineSummary } from './sightengineSummary'
import { isSightengineResult } from './sightengineSummary'

function bandPillClass(band: NonNullable<SightengineSummary['insights']>['bandKey']): string {
  if (band === 'very_high') return 'mc-sight-band-pill mc-sight-band-pill-alert'
  if (band === 'moderate') return 'mc-sight-band-pill mc-sight-band-pill-caution'
  return 'mc-sight-band-pill mc-sight-band-pill-ok'
}

/** Statut synthétique + explication — les scores détaillés sont affichés au-dessus ou en dessous (ScoreCard). */
export default function SightengineResultPanel({
  data,
  summary,
}: {
  data: unknown
  summary: SightengineSummary
}) {
  if (!isSightengineResult(data) || !summary.ok || summary.rows.length === 0) return null

  const ins = summary.insights

  return (
    <div className="mc-sight-report mc-sight-report--focus">
      <div className="mc-sight-report-inner">
        <header className="mc-sight-focus-header">
          <div>
            <p className="mc-sight-kicker">Sightengine</p>
            <h3 className="mc-sight-focus-title">Statut &amp; lecture</h3>
          </div>
          {ins ? <span className={bandPillClass(ins.bandKey)}>{ins.bandTitle}</span> : null}
        </header>

        {ins ? (
          <div className="mc-sight-narrative mc-sight-narrative--focus">
            <p className="mc-sight-narrative-lead">{ins.bandSummary}</p>
            <ul className="mc-sight-narrative-list">
              <li>{ins.dominantLine}</li>
              {ins.spreadLine ? <li>{ins.spreadLine}</li> : null}
              <li>
                Pic : <strong>{ins.maxPercent} %</strong> · plancher : <strong>{ins.minPercent} %</strong>
              </li>
            </ul>
          </div>
        ) : (
          <p className="mc-sight-narrative-lead mc-sight-narrative--focus">
            Scores bruts ci-dessous — interprétation selon la clé des indicateurs.
          </p>
        )}
      </div>
    </div>
  )
}
