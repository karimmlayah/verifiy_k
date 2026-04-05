import { useCallback, useState } from 'react'
import { summarizeSightengine, type ScoreRow } from './sightengineSummary'
import { isWinstonResult, summarizeWinston, winstonVerdict } from './winstonSummary'

type UnifiedMeta = {
  caption_used_for_text: string | null
  image_url_used: string | null
  note: string | null
}

type UnifiedResponse = {
  ok: boolean
  input_url: string
  trustlens: Record<string, unknown> | null
  trustlens_error: string | null
  source_credibility: Record<string, unknown> | null
  source_credibility_error: string | null
  sightengine: { httpStatus: number; data: unknown } | null
  sightengine_error: string | null
  winston: { httpStatus: number; data: unknown } | null
  winston_error: string | null
  meta: UnifiedMeta
  error?: string
}

function normalizePublicUrl(raw: string): string {
  let u = raw.trim()
  if (!u) return ''
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`
  return u
}

async function readJson(r: Response): Promise<unknown> {
  const t = await r.text()
  if (!t.trim()) return {}
  try {
    return JSON.parse(t) as unknown
  } catch {
    const hint =
      r.status === 404 && /cannot post|DOCTYPE html/i.test(t)
        ? ' — l’API Express n’a probablement pas reçu la requête : utilise `npm run dev` (API + Vite), vérifie API_PORT dans .env (≠ SOURCE_CREDIBILITY_PORT), puis redémarre.'
        : ''
    throw new Error(`Réponse non JSON (HTTP ${r.status}) : ${t.slice(0, 160).replace(/\s+/g, ' ')}${hint}`)
  }
}

function trustBadgeClass(label: string): string {
  if (label === 'Trusted') return 'mc-badge-ok'
  if (label === 'Suspicious') return 'mc-badge-review'
  if (label === 'High Risk' || label === 'Misleading') return 'mc-badge-suspicious'
  return 'mc-badge-review'
}

function tlStatusBadgeClass(status: string): string {
  if (status === 'Misleading') return 'mc-badge-suspicious'
  if (status === 'Uncertain') return 'mc-badge-review'
  if (status === 'Consistent') return 'mc-badge-ok'
  return 'mc-badge-review'
}

function MiniScoreCard({ row }: { row: ScoreRow }) {
  return (
    <div className="mc-score-card">
      <div className="mc-score-card-head">
        <span className="mc-score-label">{row.label}</span>
        <span className="mc-score-pct">{row.percent}%</span>
      </div>
      <div className="mc-score-bar" role="progressbar" aria-valuenow={row.percent} aria-valuemin={0} aria-valuemax={100}>
        <div className="mc-score-bar-fill" style={{ width: `${row.percent}%` }} />
      </div>
    </div>
  )
}

/**
 * Partie 4 — une URL : image IA (Sightengine), texte IA (Winston), cohérence image–légende (TrustLens), crédibilité source.
 */
export default function UnifiedPostSection() {
  const [url, setUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [res, setRes] = useState<UnifiedResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = useCallback(async () => {
    const u = normalizePublicUrl(url)
    if (!u) {
      setError('Colle l’URL du post ou de l’article (https://…).')
      return
    }
    setLoading(true)
    setError(null)
    setRes(null)
    try {
      const r = await fetch('/unified-post-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: u }),
      })
      const data = (await readJson(r)) as UnifiedResponse
      setRes(data)
      if (!r.ok) {
        const msg =
          typeof data.error === 'string'
            ? data.error
            : data.meta?.note || `Erreur HTTP ${r.status}`
        setError(msg)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [url])

  const sePayload = res?.sightengine?.data
  const seSummary = sePayload ? summarizeSightengine(sePayload) : null
  const wPayload = res?.winston?.data
  const wSum = wPayload && isWinstonResult(wPayload) ? summarizeWinston(wPayload) : null
  const wVerdict = wSum ? winstonVerdict(wSum.humanScore) : null

  const tl = res?.trustlens
  const tlStatus = tl && typeof tl.status === 'string' ? tl.status : null
  const tlScore = tl && typeof tl.context_score === 'number' ? tl.context_score : null
  const tlConf = tl && typeof tl.confidence_level === 'string' ? tl.confidence_level : null
  const tlExplain = tl && typeof tl.explanation === 'string' ? tl.explanation : null
  const scComp = tl && tl.score_components && typeof tl.score_components === 'object' ? tl.score_components : null
  const clipRaw = scComp ? (scComp as Record<string, unknown>).clip_cosine : null
  const clipNum = typeof clipRaw === 'number' ? clipRaw : null

  const sc = res?.source_credibility
  const scTrust = sc && typeof sc.source_trust === 'string' ? sc.source_trust : null
  const scRisk = sc && typeof sc.risk_score === 'number' ? sc.risk_score : null
  const scConf = sc && typeof sc.confidence_level === 'string' ? sc.confidence_level : null
  const scExplain = sc && typeof sc.explanation === 'string' ? sc.explanation : null

  return (
    <section id="partie4-detection-unifiee" className="mc-section mc-section-unified" aria-labelledby="unified-title">
      <div className="mc-section-head">
        <div className="vk-section-label">Synthèse · Partie 4</div>
        <h2 className="vk-section-title" id="unified-title">
          Détection <em>IA</em> — tout-en-un
        </h2>
        <p>
          Une <strong>seule URL</strong> de post ou d’article : le serveur Verifyk appelle en parallèle{' '}
          <strong>TrustLens</strong> (similarité image ↔ légende / CLIP), <strong>crédibilité source</strong> (Groq + heuristiques),
          <strong> Sightengine</strong> sur l’image d’aperçu (génération IA / deepfake), et <strong>Winston</strong> sur le texte
          extrait (score « humain »). Les résultats partiels s’affichent même si un service est coupé — regarde les bandeaux
          d’erreur par bloc.
        </p>
      </div>

      <div className="mc-studio mc-unified-studio">
        <div className="mc-panel">
          <h3>URL du post</h3>
          <label className="mc-select-label">
            <span>Lien public (HTTPS)</span>
            <input
              type="url"
              className="mc-input-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
              disabled={loading}
              aria-label="URL du post à analyser"
            />
          </label>
          <p className="mc-muted" style={{ fontSize: '0.82rem', marginTop: 8 }}>
            <strong>Instagram / LinkedIn / X</strong> : colle le lien du post (le préfixe <code className="mc-inline-code">https://</code>{' '}
            est ajouté si tu l’oublies). L’extraction repose sur le HTML public : Instagram est mieux couvert via TrustLens (User-Agent
            Meta) ; LinkedIn exige souvent une connexion — résultats partiels possibles. Utilise{' '}
            <code className="mc-inline-code">npm run dev</code> pour lancer à la fois l’API Node (port{' '}
            <code className="mc-inline-code">API_PORT</code>) et Vite.
          </p>
          <button type="button" className="mc-btn mc-btn-primary" style={{ marginTop: 12 }} disabled={loading || !url.trim()} onClick={run}>
            {loading ? 'Analyse agrégée en cours…' : 'Lancer la synthèse complète'}
          </button>
        </div>

        <div className="mc-panel">
          <h3>Résultat agrégé</h3>
          {error && !res ? <div className="mc-banner mc-banner-error">{error}</div> : null}
          {error && res ? (
            <div className="mc-banner mc-banner-error" role="alert">
              {error} — les blocs ci-dessous peuvent quand même contenir des résultats partiels.
            </div>
          ) : null}
          {res?.meta?.note ? (
            <div className="mc-banner mc-banner-warn" role="status">
              {res.meta.note}
            </div>
          ) : null}

          {!loading && !res && !error ? (
            <p className="mc-muted">Les quatre volets apparaîtront ici après envoi.</p>
          ) : null}

          {loading ? <p className="mc-placeholder-hint">Appels TrustLens, source, Sightengine et Winston…</p> : null}

          {res ? (
            <div className="mc-unified-grid">
              {/* Alignement image ↔ texte (TrustLens) */}
              <div className="mc-unified-card" aria-labelledby="unified-tl-head">
                <h4 id="unified-tl-head" className="mc-unified-card-title">
                  Cohérence image ↔ légende (TrustLens)
                </h4>
                {res.trustlens_error ? (
                  <p className="mc-muted mc-unified-err">{res.trustlens_error}</p>
                ) : tl ? (
                  <>
                    <p style={{ marginBottom: 8 }}>
                      {tlStatus ? (
                        <span className={`mc-badge ${tlStatusBadgeClass(tlStatus)}`}>{tlStatus}</span>
                      ) : null}{' '}
                      {tlScore != null ? (
                        <span className="mc-muted">
                          Score fusion (0–1) : <strong>{tlScore.toFixed(3)}</strong>
                        </span>
                      ) : null}
                      {tlConf ? (
                        <span className="mc-muted">
                          {' '}
                          · Confiance : <strong>{tlConf}</strong>
                        </span>
                      ) : null}
                      {clipNum != null ? (
                        <span className="mc-muted">
                          {' '}
                          · CLIP cosinus : <strong>{clipNum.toFixed(3)}</strong>
                        </span>
                      ) : null}
                    </p>
                    {tlExplain ? <p className="mc-unified-explain">{tlExplain}</p> : null}
                  </>
                ) : (
                  <p className="mc-muted">—</p>
                )}
              </div>

              {/* Source */}
              <div className="mc-unified-card" aria-labelledby="unified-sc-head">
                <h4 id="unified-sc-head" className="mc-unified-card-title">
                  Crédibilité de la source
                </h4>
                {res.source_credibility_error ? (
                  <p className="mc-muted mc-unified-err">{res.source_credibility_error}</p>
                ) : scTrust ? (
                  <>
                    <p style={{ marginBottom: 8 }}>
                      <span className={`mc-badge ${trustBadgeClass(scTrust)}`}>{scTrust}</span>
                      {scRisk != null ? (
                        <span className="mc-muted">
                          {' '}
                          · Risque : <strong>{scRisk}</strong>
                        </span>
                      ) : null}
                      {scConf ? (
                        <span className="mc-muted">
                          {' '}
                          · <strong>{scConf}</strong>
                        </span>
                      ) : null}
                    </p>
                    {scExplain ? <p className="mc-unified-explain">{scExplain}</p> : null}
                  </>
                ) : (
                  <p className="mc-muted">—</p>
                )}
              </div>

              {/* Image IA */}
              <div className="mc-unified-card" aria-labelledby="unified-se-head">
                <h4 id="unified-se-head" className="mc-unified-card-title">
                  Image — indices IA / deepfake (Sightengine)
                </h4>
                {res.sightengine_error ? (
                  <p className="mc-muted mc-unified-err">{res.sightengine_error}</p>
                ) : seSummary?.ok && seSummary.rows.length > 0 ? (
                  <div className="mc-score-grid">
                    {seSummary.rows.map((row) => (
                      <MiniScoreCard key={row.key} row={row} />
                    ))}
                  </div>
                ) : seSummary && !seSummary.ok ? (
                  <p className="mc-muted mc-unified-err">{seSummary.errorMessage || 'Réponse Sightengine incomplète.'}</p>
                ) : (
                  <p className="mc-muted">—</p>
                )}
              </div>

              {/* Texte IA */}
              <div className="mc-unified-card" aria-labelledby="unified-w-head">
                <h4 id="unified-w-head" className="mc-unified-card-title">
                  Texte — estimation « humain / IA » (Winston)
                </h4>
                {res.winston_error ? (
                  <p className="mc-muted mc-unified-err">{res.winston_error}</p>
                ) : wSum && wVerdict ? (
                  <p>
                    <span className={`mc-badge ${wVerdict.tone === 'ok' ? 'mc-badge-ok' : wVerdict.tone === 'mid' ? 'mc-badge-review' : 'mc-badge-suspicious'}`}>
                      {wVerdict.label}
                    </span>
                    <span className="mc-muted">
                      {' '}
                      — Score humain estimé : <strong>{wSum.humanScore} %</strong> (IA ~ {wSum.aiEstimate} %)
                    </span>
                  </p>
                ) : (
                  <p className="mc-muted">—</p>
                )}
              </div>
            </div>
          ) : null}

          {res?.meta?.caption_used_for_text ? (
            <details className="mc-winston-details" style={{ marginTop: 14 }}>
              <summary>Texte utilisé pour Winston (extrait)</summary>
              <div className="mc-winston-details-body">
                <p className="mc-muted" style={{ fontSize: '0.85rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {res.meta.caption_used_for_text.length > 4000
                    ? `${res.meta.caption_used_for_text.slice(0, 4000)}…`
                    : res.meta.caption_used_for_text}
                </p>
              </div>
            </details>
          ) : null}

          {res?.meta?.image_url_used ? (
            <p className="mc-muted" style={{ fontSize: '0.8rem', marginTop: 10 }}>
              Image analysée (aperçu) :{' '}
              <a href={res.meta.image_url_used} target="_blank" rel="noreferrer noopener">
                {res.meta.image_url_used.length > 80 ? `${res.meta.image_url_used.slice(0, 80)}…` : res.meta.image_url_used}
              </a>
            </p>
          ) : null}

          {res ? (
            <details className="mc-json-details" style={{ marginTop: 16 }}>
              <summary>JSON brut (réponse agrégée)</summary>
              <pre className="mc-json">{JSON.stringify(res, null, 2)}</pre>
            </details>
          ) : null}
        </div>
      </div>
    </section>
  )
}
