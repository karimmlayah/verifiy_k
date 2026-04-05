import { useCallback, useEffect, useState } from 'react'
import { apiUrl } from './envApi'
import { friendlyFetchError } from './fetchErrors'
import { fetchUrlAsFile, JURY_SAMPLE_IMAGE_URL } from './part1Helpers'

type TrustLensExtracted = {
  source_url: string
  resolved_url: string
  image_url: string
  title_snippet: string
  caption_used: string
}

type TrustLensAlt = { caption: string; cosine: number }
type TrustLensHypothesis = { label: string; cosine: number }

type TrustLensScoreComponents = Record<string, unknown>

type TrustLensApiResponse = {
  status: string
  context_score: number
  confidence_level: string
  explanation: string
  reasoning: string
  score_components?: TrustLensScoreComponents
  top_visual_hypotheses?: TrustLensHypothesis[] | null
  alternative_captions?: TrustLensAlt[] | null
  extracted?: TrustLensExtracted
}

type TrustLensPreset = {
  id: string
  label: string
  imageUrl: string
  caption: string
  filename: string
}

const TRUSTLENS_PRESETS: readonly TrustLensPreset[] = [
  {
    id: 'consistent',
    label: 'Cohérent',
    imageUrl: JURY_SAMPLE_IMAGE_URL,
    caption: 'A domestic cat with yellow eyes looking at the camera.',
    filename: 'demo-cat-consistent.jpg',
  },
  {
    id: 'contradictory',
    label: 'Contradictoire',
    imageUrl: JURY_SAMPLE_IMAGE_URL,
    caption: 'A rocket launch at night with bright flames and smoke.',
    filename: 'demo-cat-misleading.jpg',
  },
  {
    id: 'document',
    label: 'Document (OCR)',
    imageUrl:
      'https://upload.wikimedia.org/wikipedia/commons/thumb/8/8e/ReceiptSwiss.jpg/480px-ReceiptSwiss.jpg',
    caption: 'Official university diploma with gold seal and Latin honors text.',
    filename: 'demo-receipt.jpg',
  },
]

async function readJson(r: Response): Promise<unknown> {
  const t = await r.text()
  if (!t.trim()) return {}
  try {
    return JSON.parse(t) as unknown
  } catch {
    throw new Error(`Réponse non JSON (HTTP ${r.status}) : ${t.slice(0, 120)}`)
  }
}

/** Extrait le texte Groq quel que soit le nom de champ renvoyé (snake_case / camelCase). */
function extractClipDevilText(data: Record<string, unknown>): string {
  const keys = ['clip_devil', 'clipDevil', 'message', 'text', 'content'] as const
  for (const k of keys) {
    const v = data[k]
    if (typeof v === 'string') {
      const t = v.trim()
      if (t) return t
    }
  }
  return ''
}

function detailMessage(data: Record<string, unknown>, status: number): string {
  const d = data.detail
  if (typeof d === 'string') return d
  if (Array.isArray(d))
    return d
      .map((x: unknown) =>
        typeof x === 'object' && x && 'msg' in x ? String((x as { msg: string }).msg) : String(x),
      )
      .join('; ')
  return `Erreur HTTP ${status}`
}

function statusBadgeClass(status: string): string {
  if (status === 'Misleading') return 'mc-badge-suspicious'
  if (status === 'Uncertain') return 'mc-badge-review'
  if (status === 'Consistent') return 'mc-badge-ok'
  return 'mc-badge-review'
}

function scoreComponentNumber(
  sc: TrustLensScoreComponents | undefined,
  key: string,
): number | null {
  if (!sc || typeof sc !== 'object') return null
  const v = (sc as Record<string, unknown>)[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function scoreComponentBool(
  sc: TrustLensScoreComponents | undefined,
  key: string,
): boolean | null {
  if (!sc || typeof sc !== 'object') return null
  const v = (sc as Record<string, unknown>)[key]
  if (v === true) return true
  if (v === false) return false
  return null
}

function usedOcrFusion(r: TrustLensApiResponse): boolean {
  return scoreComponentBool(r.score_components, 'used_ocr_fusion') === true
}

/**
 * Partie 2 du site : cohérence image ↔ légende via CLIP (API FastAPI locale, proxy /trustlens).
 */
export default function TrustLensSection() {
  const [apiOk, setApiOk] = useState<boolean | null>(null)
  const [healthMismatch, setHealthMismatch] = useState<string | null>(null)
  const [ocrAvailable, setOcrAvailable] = useState<boolean | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [caption, setCaption] = useState('')
  const [postUrl, setPostUrl] = useState('')
  const [loading, setLoading] = useState<false | 'file' | 'url'>(false)
  const [presetLoading, setPresetLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<TrustLensApiResponse | null>(null)
  const [clipDevil, setClipDevil] = useState<string | null>(null)
  const [clipDevilModel, setClipDevilModel] = useState<string | null>(null)
  const [clipDevilFallback, setClipDevilFallback] = useState(false)
  const [clipDevilLoading, setClipDevilLoading] = useState(false)
  const [clipDevilError, setClipDevilError] = useState<string | null>(null)

  useEffect(() => {
    fetch(apiUrl('/trustlens/health'))
      .then((r) => r.json())
      .then(
        (data: {
          ok?: boolean
          service?: string
          ocr_available?: boolean
          ocr_provider?: string | null
        }) => {
          const svc = data.service
          const okTrust =
            data.ok === true && (svc === undefined || svc === 'trustlens-api')
          setApiOk(okTrust)
          setHealthMismatch(
            data.ok === true && typeof svc === 'string' && svc !== 'trustlens-api' ? svc : null,
          )
          setOcrAvailable(typeof data.ocr_available === 'boolean' ? data.ocr_available : null)
        },
      )
      .catch(() => {
        setApiOk(false)
        setHealthMismatch(null)
        setOcrAvailable(null)
      })
  }, [])

  useEffect(() => {
    if (!result) {
      setClipDevil(null)
      setClipDevilModel(null)
      setClipDevilFallback(false)
      setClipDevilError(null)
      setClipDevilLoading(false)
      return
    }
    const ac = new AbortController()
    setClipDevilLoading(true)
    setClipDevilError(null)
    fetch(apiUrl('/source-cred/clip-devil-advocate'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ac.signal,
      body: JSON.stringify({
        status: result.status,
        context_score: result.context_score,
        caption: caption.trim() || result.extracted?.caption_used || '',
        used_ocr: usedOcrFusion(result),
      }),
    })
      .then(async (r) => {
        const data = (await readJson(r)) as Record<string, unknown>
        if (!r.ok) throw new Error(detailMessage(data, r.status))
        return data
      })
      .then((data) => {
        const line = extractClipDevilText(data)
        setClipDevil(
          line ||
            'Réponse sans texte (clip_devil vide). Vérifie que l’API source-cred (port SOURCE_CREDIBILITY_PORT) tourne et que GROQ_API_KEY est définie côté serveur.',
        )
        setClipDevilModel(typeof data.model === 'string' ? data.model : null)
        setClipDevilFallback(data.fallback === true)
      })
      .catch((e) => {
        const aborted =
          (typeof DOMException !== 'undefined' && e instanceof DOMException && e.name === 'AbortError') ||
          (e instanceof Error && e.name === 'AbortError')
        if (aborted) return
        setClipDevilError(friendlyFetchError(e, 'Groq (source-cred)'))
        setClipDevil(null)
      })
      .finally(() => {
        if (!ac.signal.aborted) setClipDevilLoading(false)
      })
    return () => ac.abort()
  }, [result, caption])

  const applyPreset = useCallback(async (p: TrustLensPreset) => {
    setPresetLoading(p.id)
    setError(null)
    setResult(null)
    setClipDevil(null)
    try {
      const f = await fetchUrlAsFile(p.imageUrl, p.filename, 'image/jpeg')
      setFile(f)
      setCaption(p.caption)
    } catch (e) {
      setError(friendlyFetchError(e, 'Téléchargement de l’image d’exemple'))
    } finally {
      setPresetLoading(null)
    }
  }, [])

  const analyze = useCallback(async () => {
    setError(null)
    setResult(null)
    if (!file) {
      setError('Choisis une image.')
      return
    }
    if (!caption.trim()) {
      setError('Saisis une légende ou un texte à comparer à l’image.')
      return
    }
    setLoading('file')
    try {
      const fd = new FormData()
      fd.append('image', file)
      fd.append('caption', caption.trim())
      const r = await fetch(apiUrl('/trustlens/analyze-context'), { method: 'POST', body: fd })
      const data = (await readJson(r)) as Record<string, unknown>
      if (!r.ok) throw new Error(detailMessage(data, r.status))
      setResult(data as unknown as TrustLensApiResponse)
    } catch (e) {
      setError(friendlyFetchError(e, 'Analyse TrustLens (CLIP)'))
    } finally {
      setLoading(false)
    }
  }, [file, caption])

  const analyzeFromUrl = useCallback(async () => {
    setError(null)
    setResult(null)
    const u = postUrl.trim()
    if (!u) {
      setError('Colle l’URL du post ou de l’article (https://…).')
      return
    }
    setLoading('url')
    try {
      const r = await fetch(apiUrl('/trustlens/analyze-url'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: u }),
      })
      const data = (await readJson(r)) as Record<string, unknown>
      if (!r.ok) throw new Error(detailMessage(data, r.status))
      const body = data as unknown as TrustLensApiResponse
      setResult(body)
      if (body.extracted?.caption_used) setCaption(body.extracted.caption_used)
    } catch (e) {
      setError(friendlyFetchError(e, 'Analyse depuis URL (TrustLens)'))
    } finally {
      setLoading(false)
    }
  }, [postUrl])

  const sendCaptionToSourceCred = useCallback(() => {
    const text =
      (result?.extracted?.caption_used && result.extracted.caption_used.trim()) || caption.trim()
    if (!text) return
    const urlForP3 =
      (result?.extracted?.resolved_url || result?.extracted?.source_url || postUrl.trim() || '').trim()
    const detail = { text, url: urlForP3 || undefined }
    window.dispatchEvent(new CustomEvent('verifyk:fill-source-cred', { detail }))
    window.dispatchEvent(new CustomEvent('menacraft:fill-source-cred', { detail }))
  }, [caption, postUrl, result])

  return (
    <section id="partie2-trustlens" className="mc-section mc-section-trustlens" aria-labelledby="trustlens-title">
      <div className="mc-section-head">
        <div className="vk-section-label">Contexte visuel</div>
        <h2 className="vk-section-title" id="trustlens-title">
          Cohérence <em>image</em> &amp; légende
        </h2>
      </div>

      {apiOk === false && (
        <div className="mc-banner mc-banner-warn" role="status">
          {healthMismatch ? (
            <>
              <strong>Mauvaise API derrière /trustlens.</strong> Le <code className="mc-inline-code">/health</code>{' '}
              répond avec <code className="mc-inline-code">service: {healthMismatch}</code> au lieu de{' '}
              <code className="mc-inline-code">trustlens-api</code> (souvent l’API Source Credibility sur le même port).
              Vérifie <code className="mc-inline-code">TRUSTLENS_PORT</code> et{' '}
              <code className="mc-inline-code">SOURCE_CREDIBILITY_PORT</code> dans{' '}
              <code className="mc-inline-code">.env</code> (ports distincts, alignés avec le proxy Vite), puis redémarre{' '}
              <code className="mc-inline-code">npm run dev</code>.
            </>
          ) : (
            <>
              <strong>API TrustLens inactive (port 8000 par défaut).</strong> Second terminal :{' '}
              <code className="mc-inline-code">cd trustlens-api</code> puis{' '}
              <code className="mc-inline-code">uvicorn main:app --reload --host 127.0.0.1 --port 8000</code>
              (ou <code className="mc-inline-code">TRUSTLENS_PORT</code> dans <code className="mc-inline-code">.env</code>
              ). Le front passe par le proxy Vite <code className="mc-inline-code">/trustlens</code> — même idée que{' '}
              <code className="mc-inline-code">/source-cred</code> pour la Partie 3.
            </>
          )}
        </div>
      )}
      {apiOk === true && ocrAvailable === false && (
        <div className="mc-banner mc-banner-warn" role="status">
          <strong>OCR non configuré.</strong> Ajoute <code className="mc-inline-code">API_NINJAS_KEY</code> dans la racine{' '}
          <code className="mc-inline-code">.env</code> (recommandé), ou installe{' '}
          <a href="https://github.com/UB-Mannheim/tesseract/wiki" target="_blank" rel="noopener noreferrer">
            Tesseract
          </a>{' '}
          + <code className="mc-inline-code">pip install pytesseract</code> et éventuellement{' '}
          <code className="mc-inline-code">TRUSTLENS_TESSERACT_CMD</code>, puis redémarre{' '}
          <code className="mc-inline-code">uvicorn</code>.
        </div>
      )}

      <div className="mc-studio mc-trustlens-studio">
        <div className="mc-panel">
          <h3>Image + légende</h3>
          <p className="mc-muted">
            Téléverse une image et la phrase (tweet, titre, légende) à laquelle tu veux la confronter.
          </p>

          <details className="mc-source-cred-examples">
            <summary>
              <span className="mc-placeholder-hint">
                <strong>Exemples prêts à l’emploi</strong> (comme les URL de la Partie 3) — remplit image + légende ; lance
                ensuite « Analyser ».
              </span>
            </summary>
            <ul className="mc-source-cred-example-list">
              {TRUSTLENS_PRESETS.map((p) => (
                <li key={p.id}>
                  <span className="mc-source-cred-example-label">{p.label}</span>
                  <span className="mc-muted mc-text-meta" style={{ display: 'block', marginTop: 4 }}>
                    {p.caption.length > 72 ? `${p.caption.slice(0, 72)}…` : p.caption}
                  </span>
                  <button
                    type="button"
                    className="mc-btn mc-btn-ghost mc-source-cred-example-fill"
                    onClick={() => applyPreset(p)}
                    disabled={loading !== false || apiOk === false || presetLoading !== null}
                  >
                    {presetLoading === p.id ? 'Téléchargement…' : 'Remplir'}
                  </button>
                </li>
              ))}
            </ul>
          </details>

          <div className="mc-select-label mc-trustlens-file-field">
            <span>Image</span>
            <label className="mc-file-label mc-trustlens-file-label">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif"
                className="mc-file-input"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <span className="mc-btn mc-btn-ghost">Choisir une image…</span>
            </label>
            {file ? <p className="mc-muted mc-text-meta">{file.name}</p> : null}
          </div>
          <label className="mc-select-label">
            <span>Légende / texte du post</span>
            <textarea
              className="mc-textarea mc-trustlens-caption"
              rows={4}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="Ex. Manifestation pacifique à Paris (vérifie si l’image correspond vraiment…)"
              aria-label="Légende à comparer à l’image"
            />
          </label>
          <button
            type="button"
            className="mc-btn mc-btn-primary"
            onClick={analyze}
            disabled={loading !== false || apiOk === false}
          >
            {loading === 'file' ? 'Analyse CLIP…' : 'Analyser la cohérence'}
          </button>

          <div className="mc-trustlens-url-block" aria-labelledby="trustlens-url-heading">
            <h4 id="trustlens-url-heading" className="mc-trustlens-subheading">
              Ou lien (Facebook, LinkedIn, article…)
            </h4>
            <p className="mc-muted mc-trustlens-url-hint">
              On récupère l’image et le texte d’aperçu (balises Open Graph / Twitter) puis on lance la même analyse CLIP.
              Pour Instagram / Facebook, le serveur tente aussi des en-têtes type « aperçu de lien » Meta et l’analyse du
              JSON de la page ; si le post est privé ou bloqué, repasse par le mode manuel ci-dessus.
            </p>
            <label className="mc-select-label">
              <span>URL du post</span>
              <input
                type="url"
                className="mc-input-url mc-trustlens-url-input"
                value={postUrl}
                onChange={(e) => setPostUrl(e.target.value)}
                placeholder="https://www.example.com/article ou lien public de post"
                inputMode="url"
                autoComplete="off"
                aria-label="URL du post à analyser"
              />
            </label>
            <button
              type="button"
              className="mc-btn mc-btn-ghost mc-trustlens-url-submit"
              onClick={analyzeFromUrl}
              disabled={loading !== false || apiOk === false}
            >
              {loading === 'url' ? 'Téléchargement + CLIP…' : 'Analyser depuis le lien'}
            </button>
          </div>
        </div>

        <div className="mc-panel">
          <h3>Résultat</h3>

          {error ? (
            <div className="mc-banner mc-banner-error" role="alert">
              {error}
            </div>
          ) : null}
          {!error && !result && !loading && <p className="mc-placeholder-hint">Le score et le statut apparaîtront ici.</p>}
          {loading === 'file' && <p className="mc-placeholder-hint">CLIP calcule la similarité image–texte…</p>}
          {loading === 'url' && (
            <p className="mc-placeholder-hint">Téléchargement de la page et de l’image, puis analyse CLIP…</p>
          )}
          {result ? (
            <>
              <div className="mc-trustlens-clip-section" aria-label="Résultat analyse CLIP">
                <h4 className="mc-source-cred-subtitle" style={{ marginTop: 0 }}>
                  Étape 1 — Cohérence CLIP
                </h4>
                <div className="mc-trustlens-result-head">
                  <span className={`mc-badge ${statusBadgeClass(result.status)}`}>{result.status}</span>
                  <div className="mc-trustlens-score-wrap">
                    {scoreComponentBool(result.score_components, 'used_ocr_fusion') === true ? (
                      <>
                        <span className="mc-trustlens-score-label">Score final (fusion, 0…1)</span>
                        <strong className="mc-trustlens-score-val">
                          {Number(result.context_score).toFixed(4)}
                        </strong>
                        {scoreComponentNumber(result.score_components, 'clip_cosine') != null ? (
                          <p className="mc-muted mc-trustlens-score-secondary">
                            CLIP (cosinus brut, −1…1){' '}
                            <strong>{scoreComponentNumber(result.score_components, 'clip_cosine')!.toFixed(4)}</strong>
                          </p>
                        ) : null}
                        <span className="mc-muted">
                          Score fusion CLIP+OCR sur [0,1]. Seuils indicatifs : &lt; 0,32 / 0,56.
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="mc-trustlens-score-label">Cosinus (CLIP)</span>
                        <strong className="mc-trustlens-score-val">
                          {Number(result.context_score).toFixed(4)}
                        </strong>
                        <span className="mc-muted">Seuils indicatifs cosinus : &lt; 0,28 / 0,55.</span>
                      </>
                    )}
                  </div>
                  <div className="mc-trustlens-score-wrap mc-trustlens-confidence-wrap">
                    <span className="mc-trustlens-score-label">Confiance</span>
                    <strong className="mc-trustlens-confidence-val">{result.confidence_level ?? '—'}</strong>
                  </div>
                </div>
                <p className="mc-trustlens-explanation">{result.explanation}</p>
                {result.reasoning ? <p className="mc-trustlens-reasoning">{result.reasoning}</p> : null}
                {result.extracted ? (
                  <div className="mc-trustlens-extracted">
                    <strong className="mc-trustlens-extracted-title">Extrait du lien</strong>
                    <p className="mc-muted mc-text-meta">
                      <a href={result.extracted.resolved_url} target="_blank" rel="noopener noreferrer">
                        {result.extracted.source_url}
                      </a>
                    </p>
                    <div className="mc-trustlens-extracted-preview">
                      <img
                        src={result.extracted.image_url}
                        alt="Aperçu extrait du lien"
                        className="mc-trustlens-extracted-img"
                        loading="lazy"
                      />
                    </div>
                    <p className="mc-trustlens-extracted-caption-label">Texte comparé à l’image (meta / titre)</p>
                    <p className="mc-trustlens-extracted-caption">{result.extracted.caption_used}</p>
                  </div>
                ) : null}
              </div>

              <div className="mc-trustlens-groq-section" style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--mc-border)' }}>
                <h4 className="mc-source-cred-subtitle">Étape 2 — Retour Groq (après CLIP)</h4>
                <p className="mc-muted mc-text-meta" style={{ marginBottom: 10 }}>
                  Une fois le score CLIP affiché, le serveur demande à Groq une lecture critique (limites, sarcasme, contexte…).
                </p>
                {clipDevilLoading ? (
                  <p className="mc-muted mc-text-meta">Groq rédige le commentaire…</p>
                ) : clipDevilError ? (
                  <div className="mc-banner mc-banner-warn" role="status">
                    <strong>Retour Groq indisponible.</strong> L’endpoint{' '}
                    <code className="mc-inline-code">/source-cred/clip-devil-advocate</code> n’a pas répondu :{' '}
                    {clipDevilError}
                  </div>
                ) : clipDevil ? (
                  <div className="mc-devil-advocate mc-trustlens-clip-devil" role="region" aria-label="Commentaire Groq">
                    <p className="mc-muted" style={{ fontSize: '0.8rem', marginTop: 0, marginBottom: 8 }}>
                      {clipDevilFallback ? (
                        <>
                          <span className="mc-badge mc-badge-review">fallback</span>{' '}
                        </>
                      ) : null}
                      {clipDevilModel ? <code className="mc-inline-code">{clipDevilModel}</code> : null}
                    </p>
                    <p className="mc-devil-block">{clipDevil}</p>
                  </div>
                ) : (
                  <p className="mc-muted mc-text-meta">En attente du retour Groq…</p>
                )}
              </div>

              <div className="mc-trustlens-actions-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
                <button type="button" className="mc-btn mc-btn-ghost" onClick={sendCaptionToSourceCred}>
                  Envoyer la légende vers crédibilité source (Partie 3)
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </section>
  )
}
