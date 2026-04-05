import { buildResembleDetectReportView, type ResembleDetectReportViewModel } from './resembleDetectReportModel'

function ReportTable({ rows }: { rows: { label: string; value: string }[] }) {
  return (
    <div className="mc-resemble-table">
      {rows.map((r) => (
        <div key={r.label} className="mc-resemble-table-row">
          <span className="mc-resemble-table-label">{r.label}</span>
          <span className="mc-resemble-table-value">{r.value}</span>
        </div>
      ))}
    </div>
  )
}

function SummaryCard({
  title,
  children,
  accent,
}: {
  title: string
  children: React.ReactNode
  accent?: 'teal' | 'red' | 'green'
}) {
  return (
    <div className={`mc-resemble-summary-card mc-resemble-accent-${accent ?? 'teal'}`}>
      <div className="mc-resemble-summary-title">{title}</div>
      <div className="mc-resemble-summary-body">{children}</div>
    </div>
  )
}

export default function ResembleDetectReport({ data }: { data: unknown }) {
  const m: ResembleDetectReportViewModel | null = buildResembleDetectReportView(data)
  if (!m) return null

  const root = data && typeof data === 'object' ? (data as Record<string, unknown>) : null
  const apiSuccess = root?.success !== false

  const onPrint = () => {
    window.print()
  }

  const verdictBadgeClass =
    m.verdictVariant === 'fake'
      ? 'mc-resemble-verdict-fake'
      : m.verdictVariant === 'real'
        ? 'mc-resemble-verdict-real'
        : 'mc-resemble-verdict-neutral'

  const fileDetailsRows = [
    { label: 'FILE TYPE', value: m.fileTypeRow },
    { label: 'FILE NAME', value: m.fileNameRow },
    { label: 'STATUS', value: m.statusRow },
    { label: 'DATE SUBMITTED', value: m.dateSubmittedRow },
    { label: 'AUTHOR', value: m.authorRow },
    { label: 'USER ID', value: m.userIdRow },
    { label: 'SIZE (KB)', value: m.sizeKbRow },
    { label: 'PRIVACY MODE', value: m.privacyRow },
    { label: 'MD5 HASH', value: m.md5Row },
  ]

  const imageScoreTable =
    m.imageScore != null ? m.imageScore.replace(/%$/, '').trim() || m.imageScore : '—'

  return (
    <div className="mc-resemble-report" id="mc-resemble-report-anchor" tabIndex={-1}>
      <div className="mc-resemble-report-inner">
        {!apiSuccess && (
          <p className="mc-resemble-api-warn mc-no-print" role="status">
            L’API Resemble a renvoyé <code>success: false</code> — vérifie le message d’erreur dans le JSON brut.
          </p>
        )}
        <header className="mc-resemble-report-header">
          <div>
            <p className="mc-resemble-kicker">DETECT REPORT · VERIFYK</p>
            <h3 className="mc-resemble-filename" title={m.fileName}>
              {m.fileName}
            </h3>
            <p className="mc-resemble-subtitle">{m.subtitleLine}</p>
          </div>
          <div className="mc-resemble-header-actions mc-no-print">
            <a
              className="mc-btn mc-btn-ghost mc-resemble-header-btn"
              href="https://app.resemble.ai"
              target="_blank"
              rel="noopener noreferrer"
            >
              Ask Intelligence
            </a>
            <button type="button" className="mc-btn mc-btn-primary mc-resemble-header-btn" onClick={onPrint}>
              Print Report
            </button>
          </div>
        </header>

        <div className="mc-resemble-summary-grid">
          <SummaryCard title="VERDICT" accent={m.verdictVariant === 'fake' ? 'red' : m.verdictVariant === 'real' ? 'green' : 'teal'}>
            <span className={`mc-resemble-verdict-pill ${verdictBadgeClass}`}>{m.verdictText}</span>
          </SummaryCard>
          <SummaryCard title="MEDIA">
            <p className="mc-resemble-summary-strong">{m.mediaTypeLabel}</p>
            <p className="mc-resemble-summary-muted">{m.fileName}</p>
            {m.mediaSizeKb && <p className="mc-resemble-summary-muted">{m.mediaSizeKb} KB</p>}
          </SummaryCard>
          <SummaryCard title="SUBMITTED">
            <p className="mc-resemble-summary-muted">{m.submittedAt ?? '—'}</p>
            {m.author && <p className="mc-resemble-summary-strong">{m.author}</p>}
            {m.userId && <p className="mc-resemble-summary-muted">ID #{m.userId}</p>}
          </SummaryCard>
          <SummaryCard title="CONFIDENCE SNAPSHOT">
            {m.imageScoreLine && <p className="mc-resemble-summary-strong">{m.imageScoreLine}</p>}
            {m.checksumLine && <p className="mc-resemble-summary-muted mc-resemble-checksum">{m.checksumLine}</p>}
            {!m.imageScoreLine && !m.checksumLine && <p className="mc-resemble-summary-muted">—</p>}
          </SummaryCard>
        </div>

        <section className="mc-resemble-section">
          <h4 className="mc-resemble-section-title">File Details</h4>
          <div className="mc-resemble-panel">
            <ReportTable rows={fileDetailsRows} />
          </div>
        </section>

        <section className="mc-resemble-section" aria-label="Detect Results">
          <h4 className="mc-resemble-section-title">Detect Results</h4>
          <div className="mc-resemble-panel mc-resemble-detect-panel">
            <div className="mc-resemble-detect-grid">
              <div className="mc-resemble-detect-row">
                <span className="mc-resemble-detect-label">LABEL</span>
                <span className="mc-resemble-detect-value">{m.detectLabelDisplay}</span>
              </div>
              <div className="mc-resemble-detect-row">
                <span className="mc-resemble-detect-label">{m.aggregatedScoreLabel}</span>
                <span className="mc-resemble-detect-value">{imageScoreTable}</span>
              </div>
              {m.forgeryScore ? (
                <div className="mc-resemble-detect-row">
                  <span className="mc-resemble-detect-label mc-resemble-detect-label-with-beta">
                    <span>FORGERY LOCALIZATION SCORE</span>
                    <span className="mc-resemble-beta">BETA</span>
                  </span>
                  <span className="mc-resemble-detect-value mc-resemble-detect-value-stack">
                    <span className="mc-resemble-detect-score-main">{m.forgeryScore}</span>
                    <p className="mc-resemble-detect-hint-inline">
                      Detects tampering and locates manipulated regions
                    </p>
                    {m.heatmapUrl ? (
                      <a
                        className="mc-resemble-heatmap-link mc-resemble-heatmap-link-inline"
                        href={m.heatmapUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        View Heatmap
                      </a>
                    ) : null}
                  </span>
                </div>
              ) : m.heatmapUrl ? (
                <div className="mc-resemble-detect-row">
                  <span className="mc-resemble-detect-label">VISUALIZATION</span>
                  <span className="mc-resemble-detect-value mc-resemble-detect-value-stack">
                    <a className="mc-resemble-heatmap-link mc-resemble-heatmap-link-inline" href={m.heatmapUrl} target="_blank" rel="noopener noreferrer">
                      View Heatmap
                    </a>
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {m.mediaPreviewUrl && (
          <section className="mc-resemble-section">
            <h4 className="mc-resemble-section-title">Media Preview</h4>
            <div className="mc-resemble-panel mc-resemble-media-panel">
              <p className="mc-resemble-media-caption">Analyzed Image</p>
              <div className="mc-resemble-media-frame">
                <img src={m.mediaPreviewUrl} alt="" className="mc-resemble-media-img" loading="lazy" />
              </div>
            </div>
          </section>
        )}

        {m.heatmapUrl && (
          <section className="mc-resemble-section">
            <h4 className="mc-resemble-section-title">Deepfake Visualization</h4>
            <div className="mc-resemble-panel mc-resemble-media-panel">
              <p className="mc-resemble-media-caption">Heatmap (Resemble)</p>
              <div className="mc-resemble-media-frame">
                <img src={m.heatmapUrl} alt="" className="mc-resemble-media-img" loading="lazy" />
              </div>
            </div>
          </section>
        )}

        <section className="mc-resemble-section">
          <h4 className="mc-resemble-section-title">Image Intelligence Results</h4>
          <details className="mc-resemble-details">
            <summary>Detailed Analysis</summary>
            {m.intelligenceSnippet ? (
              <p className="mc-resemble-intel-text">{m.intelligenceSnippet}</p>
            ) : (
              <p className="mc-resemble-summary-muted">
                Aucun bloc intelligence dans la réponse JSON (active <code>RESEMBLE_INTELLIGENCE=true</code> côté serveur
                si ton plan Resemble le permet).
              </p>
            )}
          </details>
          <details className="mc-resemble-details">
            <summary>Content Credentials (C2PA)</summary>
            <p className="mc-resemble-summary-muted">
              {m.hasC2pa
                ? 'Des métadonnées C2PA sont présentes dans la réponse — voir le JSON brut pour le détail.'
                : 'Non signalé dans la réponse API pour ce média.'}
            </p>
          </details>
        </section>
      </div>
    </div>
  )
}
