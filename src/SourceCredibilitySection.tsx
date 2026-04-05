import { useCallback, useEffect, useState } from 'react'
import { apiUrl } from './envApi'
import { friendlyFetchError } from './fetchErrors'

type DevilAdvocate = {
  challenge?: string
  could_still_be_honest?: string
  could_still_be_deceptive?: string
  next_checks?: string
  fallback?: boolean
  model?: string | null
}

type SourceCredDetails = {
  url_risk: number
  text_risk: number
  text_behavior_risk?: number
  llm_simulated_tier?: string
  llm_simulated_risk?: number
  groq_label?: string
  groq_confidence?: number
  groq_reason?: string
  groq_fallback?: boolean
  groq_model?: string | null
  llm_source?: string
  devil_advocate?: DevilAdvocate
}

type SourceCredResponse = {
  source_trust: string
  risk_score: number
  confidence_level: string
  details: SourceCredDetails
  explanation: string
  pipeline_agents?: string[]
  pipeline_order?: string[]
}

type ExtractionInfo = {
  post_url: string
  caption_extracted: string
  title: string | null
  snippet_source: string
  note: string | null
}

type PostUrlAnalysisResponse = SourceCredResponse & { extraction: ExtractionInfo }

type AnalyzeFullResponse = {
  final_verdict: string
  confidence: number
  explanation: string
  fusion_reasoning: string
  cross_module_flags: string[]
  context: Record<string, unknown>
  source: SourceCredResponse
  llm: Record<string, unknown>
  devil_advocate?: DevilAdvocate
  /** Identifiants des agents exécutés (ordre réel). */
  pipeline_agents?: string[]
  /** Ordre canonique du pipeline multimodal. */
  pipeline_order?: string[]
}

type BatchWatchRow = {
  url: string
  source_trust: string
  risk_score: number | null
  confidence_level: string
  snippet_source: string
  caption_preview: string
  explanation_short: string
  error: string | null
}

type BatchWatchResponse = {
  generated_at: string
  rows: BatchWatchRow[]
  csv: string
  pdf_base64?: string
  pdf_error?: string
}

async function readJson(r: Response): Promise<unknown> {
  const t = await r.text()
  if (!t.trim()) return {}
  try {
    return JSON.parse(t) as unknown
  } catch {
    throw new Error(`Réponse non JSON (HTTP ${r.status}) : ${t.slice(0, 120)}`)
  }
}

function apiErrorMessage(data: Record<string, unknown>, status: number): string {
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

function trustBadgeClass(label: string): string {
  if (label === 'Trusted') return 'mc-badge-ok'
  if (label === 'Suspicious') return 'mc-badge-review'
  if (label === 'High Risk') return 'mc-badge-suspicious'
  if (label === 'Misleading') return 'mc-badge-suspicious'
  return 'mc-badge-review'
}

function downloadBlob(filename: string, blob: Blob) {
  const u = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = u
  a.download = filename
  a.click()
  URL.revokeObjectURL(u)
}

function downloadCsvFile(filename: string, csv: string) {
  downloadBlob(filename, new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }))
}

function downloadPdfFromBase64(filename: string, b64: string) {
  const bin = atob(b64)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  downloadBlob(filename, new Blob([arr], { type: 'application/pdf' }))
}

function DevilAdvocatePanel({ da }: { da: DevilAdvocate | undefined }) {
  if (!da) return null
  const has =
    (da.challenge && da.challenge.trim()) ||
    (da.could_still_be_honest && da.could_still_be_honest.trim()) ||
    (da.could_still_be_deceptive && da.could_still_be_deceptive.trim()) ||
    (da.next_checks && da.next_checks.trim())
  if (!has) return null
  const groqFallback = da.fallback === true
  return (
    <div className="mc-devil-advocate" role="region" aria-label="Avocat du diable — contre-analyse">
      <h4 className="mc-source-cred-subtitle">Avocat du diable</h4>
      <p className="mc-muted" style={{ fontSize: '0.8rem', marginTop: -4, marginBottom: 12 }}>
        {groqFallback ? (
          <>
            <span className="mc-badge mc-badge-review">Mode secours · pas d’appel Groq</span> Phrases fixes ou
            génériques côté serveur (clé absente, erreur API ou réponse non JSON). Ce n’est{' '}
            <strong>pas</strong> la même chose qu’un texte regénéré par l’IA.
          </>
        ) : (
          'Second passage LLM : limites du verdict automatique et pistes de vérification.'
        )}
      </p>
      {groqFallback ? (
        <p className="mc-muted" style={{ fontSize: '0.78rem', marginTop: -8, marginBottom: 12 }}>
          Pour du texte IA à chaque fois : définis GROQ_API_KEY pour l’API source-cred et redémarre uvicorn.
        </p>
      ) : null}
      {da.challenge ? (
        <p className="mc-devil-block">
          <strong>Contester le verdict</strong> — {da.challenge}
        </p>
      ) : null}
      {da.could_still_be_honest ? (
        <p className="mc-devil-block">
          <strong>Si c’est risqué, pourquoi ça pourrait quand même être honnête</strong> — {da.could_still_be_honest}
        </p>
      ) : null}
      {da.could_still_be_deceptive ? (
        <p className="mc-devil-block">
          <strong>Si c’est rassurant, pourquoi ça pourrait quand même tromper</strong> — {da.could_still_be_deceptive}
        </p>
      ) : null}
      {da.next_checks ? (
        <p className="mc-devil-block mc-devil-next">
          <strong>À vérifier</strong> — {da.next_checks}
        </p>
      ) : null}
    </div>
  )
}

/**
 * URLs publiques avec souvent des balises Open Graph / meta exploitables par l’extracteur.
 * (Réseaux type Instagram / X / TikTok : légende souvent absente côté HTML — coller le texte à la main.)
 */
const SOURCE_CRED_EXAMPLE_URLS: readonly { label: string; url: string }[] = [
  { label: 'GitHub — dépôt React', url: 'https://github.com/facebook/react' },
  { label: 'GitHub — dépôt VS Code', url: 'https://github.com/microsoft/vscode' },
  { label: 'GitHub — dépôt Node.js', url: 'https://github.com/nodejs/node' },
  { label: 'npm — fiche package', url: 'https://www.npmjs.com/package/typescript' },
  { label: 'PyPI — fiche package', url: 'https://pypi.org/project/requests/' },
  { label: 'MDN — documentation web', url: 'https://developer.mozilla.org/en-US/docs/Web/HTTP' },
  { label: 'Python — doc stdlib', url: 'https://docs.python.org/3/library/json.html' },
  { label: 'Hugging Face — fiche modèle', url: 'https://huggingface.co/bert-base-uncased' },
  { label: 'Kubernetes — page doc', url: 'https://kubernetes.io/docs/concepts/overview/what-is-kubernetes/' },
  { label: 'Rust — The Book', url: 'https://doc.rust-lang.org/book/' },
  { label: 'Wikipédia (EN)', url: 'https://en.wikipedia.org/wiki/Open_Graph_protocol' },
  { label: 'Exercice — crypto / DNS', url: 'http://free-crypto-bonus.xyz/win-now' },
  { label: 'Exercice — banque / phishing', url: 'http://login-secure-bank.verify-user.click' },
  { label: 'Exercice — argent rapide', url: 'http://earn-money-fast.top/guaranteed' },
  { label: 'Exercice — clickbait', url: 'http://shocking-news-2026.biz/breaking' },
]

/** Démo veille batch : URLs stables (OG) — sans RSS pour éviter les erreurs DNS sur le flux. */
const BATCH_WATCH_DEMO_URLS = `https://github.com/facebook/react
https://www.npmjs.com/package/typescript`

/** Flux RSS public (si la machine uvicorn a Internet + DNS). */
const BATCH_WATCH_DEMO_RSS = 'https://news.ycombinator.com/rss'

/**
 * Partie 3 — crédibilité de la source (texte + URL optionnelle).
 * API FastAPI locale, proxy Vite : /source-cred
 */
export default function SourceCredibilitySection() {
  const [apiOk, setApiOk] = useState<boolean | null>(null)
  const [healthMismatch, setHealthMismatch] = useState<string | null>(null)
  const [groqOk, setGroqOk] = useState<boolean | null>(null)
  const [text, setText] = useState('')
  const [url, setUrl] = useState('')
  const [postUrl, setPostUrl] = useState('')
  const [fullImage, setFullImage] = useState<File | null>(null)
  const [loading, setLoading] = useState<'manual' | 'post' | 'full' | false>(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<SourceCredResponse | null>(null)
  const [postExtraction, setPostExtraction] = useState<ExtractionInfo | null>(null)
  const [fullResult, setFullResult] = useState<AnalyzeFullResponse | null>(null)
  const [batchUrlsText, setBatchUrlsText] = useState('')
  const [batchRss, setBatchRss] = useState('')
  const [batchMax, setBatchMax] = useState(15)
  const [batchIncludePdf, setBatchIncludePdf] = useState(true)
  const [batchLoading, setBatchLoading] = useState(false)
  const [batchError, setBatchError] = useState<string | null>(null)
  const [batchData, setBatchData] = useState<BatchWatchResponse | null>(null)

  useEffect(() => {
    fetch(apiUrl('/source-cred/health'))
      .then((r) => r.json())
      .then((data: { ok?: boolean; service?: string; groq_configured?: boolean }) => {
        const svc = data.service
        const isSourceCred =
          data.ok === true && (svc === undefined || svc === 'source-credibility')
        setApiOk(isSourceCred)
        setHealthMismatch(
          data.ok === true && typeof svc === 'string' && svc !== 'source-credibility'
            ? svc
            : null,
        )
        setGroqOk(typeof data.groq_configured === 'boolean' ? data.groq_configured : null)
      })
      .catch(() => {
        setApiOk(false)
        setHealthMismatch(null)
      })
  }, [])

  useEffect(() => {
    const handler = (ev: Event) => {
      const e = ev as CustomEvent<{ text?: string; url?: string }>
      const d = e.detail || {}
      if (typeof d.text === 'string') setText(d.text)
      if (typeof d.url === 'string') setUrl(d.url)
      window.requestAnimationFrame(() => {
        document.getElementById('partie3-source-credibility')?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        })
      })
    }
    window.addEventListener('verifyk:fill-source-cred', handler)
    window.addEventListener('menacraft:fill-source-cred', handler)
    return () => {
      window.removeEventListener('verifyk:fill-source-cred', handler)
      window.removeEventListener('menacraft:fill-source-cred', handler)
    }
  }, [])

  const analyze = useCallback(async () => {
    setError(null)
    setResult(null)
    setPostExtraction(null)
    setFullResult(null)
    if (!text.trim()) {
      setError('Saisis un texte (post, légende, extrait d’article…).')
      return
    }
    setLoading('manual')
    try {
      const r = await fetch(apiUrl('/source-cred/analyze-source'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: text.trim(),
          url: url.trim() || null,
        }),
      })
      const data = (await readJson(r)) as Record<string, unknown>
      if (!r.ok) throw new Error(apiErrorMessage(data, r.status))
      setResult(data as unknown as SourceCredResponse)
    } catch (e) {
      setError(friendlyFetchError(e, 'Analyse source (texte + URL)'))
    } finally {
      setLoading(false)
    }
  }, [text, url])

  const analyzeFromPostUrl = useCallback(async () => {
    setError(null)
    setResult(null)
    setPostExtraction(null)
    setFullResult(null)
    const u = postUrl.trim()
    if (!u) {
      setError('Colle le lien du post ou de l’article (https://…).')
      return
    }
    setLoading('post')
    try {
      const r = await fetch(apiUrl('/source-cred/analyze-post-url'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: u }),
      })
      const data = (await readJson(r)) as Record<string, unknown>
      if (!r.ok) throw new Error(apiErrorMessage(data, r.status))
      const body = data as unknown as PostUrlAnalysisResponse
      setResult(body)
      setPostExtraction(body.extraction)
      setText(body.extraction.caption_extracted)
      setUrl(body.extraction.post_url)
    } catch (e) {
      setError(friendlyFetchError(e, 'Analyse depuis URL de post'))
    } finally {
      setLoading(false)
    }
  }, [postUrl])

  const analyzeFullPipeline = useCallback(async () => {
    setError(null)
    setFullResult(null)
    setResult(null)
    setPostExtraction(null)
    if (!fullImage) {
      setError('Choisis une image pour l’analyse multi-modale (CLIP + source + fusion).')
      return
    }
    if (!text.trim()) {
      setError('Remplis la légende dans « Texte à évaluer » (utilisée comme caption CLIP).')
      return
    }
    setLoading('full')
    try {
      const fd = new FormData()
      fd.append('image', fullImage)
      fd.append('caption', text.trim())
      if (url.trim()) fd.append('url', url.trim())
      const r = await fetch(apiUrl('/source-cred/analyze-full'), { method: 'POST', body: fd })
      const data = (await readJson(r)) as Record<string, unknown>
      if (!r.ok) throw new Error(apiErrorMessage(data, r.status))
      setFullResult(data as unknown as AnalyzeFullResponse)
    } catch (e) {
      setError(friendlyFetchError(e, 'Analyse complète (image + texte)'))
    } finally {
      setLoading(false)
    }
  }, [fullImage, text, url])

  const runBatchWatchCb = useCallback(async () => {
    setBatchError(null)
    setBatchData(null)
    if (!batchUrlsText.trim() && !batchRss.trim()) {
      setBatchError('Colle au moins une URL par ligne ou une URL de flux RSS.')
      return
    }
    setBatchLoading(true)
    try {
      const r = await fetch(apiUrl('/source-cred/batch-watch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urls_text: batchUrlsText.trim() || null,
          rss_url: batchRss.trim() || null,
          max_items: batchMax,
          include_pdf: batchIncludePdf,
        }),
      })
      const data = (await readJson(r)) as Record<string, unknown>
      if (!r.ok) throw new Error(apiErrorMessage(data, r.status))
      setBatchData(data as unknown as BatchWatchResponse)
    } catch (e) {
      setBatchError(friendlyFetchError(e, 'Veille RSS / URLs'))
    } finally {
      setBatchLoading(false)
    }
  }, [batchUrlsText, batchRss, batchMax, batchIncludePdf])

  const fillBatchDemoUrlsOnly = useCallback(() => {
    setBatchError(null)
    setBatchData(null)
    setBatchUrlsText(BATCH_WATCH_DEMO_URLS)
    setBatchRss('')
    setBatchMax(5)
  }, [])

  const fillBatchDemoRssOnly = useCallback(() => {
    setBatchError(null)
    setBatchData(null)
    setBatchUrlsText('')
    setBatchRss(BATCH_WATCH_DEMO_RSS)
    setBatchMax(10)
  }, [])

  const pct = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 1000) / 10
  const busy = Boolean(loading) || batchLoading

  return (
    <section
      id="partie3-source-credibility"
      className="mc-section mc-section-source-cred"
      aria-labelledby="source-cred-title"
    >
      <div className="mc-section-head">
        <div className="vk-section-label">Source &amp; lien</div>
        <h2 className="vk-section-title" id="source-cred-title">
          Crédibilité de la <em>source</em>
        </h2>
      </div>

      <p className="mc-muted mc-text-meta" style={{ margin: '12px 0 10px', fontSize: '0.88rem', lineHeight: 1.55 }}>
        <strong>Pipeline agents</strong> (analyse complète avec image,{' '}
        <code className="mc-inline-code">POST /source-cred/analyze-full</code>) :{' '}
        <code className="mc-inline-code">trustlens_context</code> →{' '}
        <code className="mc-inline-code">source_credibility</code> →{' '}
        <code className="mc-inline-code">devil_advocate</code> →{' '}
        <code className="mc-inline-code">fusion</code> → <code className="mc-inline-code">narrator</code>, orchestrés
        dans <code className="mc-inline-code">source_credibility_api</code> derrière le proxy{' '}
        <code className="mc-inline-code">/source-cred</code>.
      </p>

      {apiOk === false && (
        <div className="mc-banner mc-banner-warn" role="status">
          {healthMismatch ? (
            <>
              <strong>Mauvaise API derrière /source-cred.</strong> Le <code className="mc-inline-code">/health</code>{' '}
              répond avec <code className="mc-inline-code">service: {healthMismatch}</code> au lieu de{' '}
              <code className="mc-inline-code">source-credibility</code> (souvent TrustLens sur le même port que le proxy).
              Vérifie <code className="mc-inline-code">TRUSTLENS_PORT</code> et{' '}
              <code className="mc-inline-code">SOURCE_CREDIBILITY_PORT</code> dans{' '}
              <code className="mc-inline-code">.env</code> (ports différents, alignés avec Vite), puis redémarre{' '}
              <code className="mc-inline-code">npm run dev</code>.
            </>
          ) : (
            <>
              <strong>API Source Credibility inactive.</strong> Terminal :{' '}
              <code className="mc-inline-code">cd source_credibility_api</code> puis{' '}
              <code className="mc-inline-code">pip install -r requirements.txt</code> et{' '}
              <code className="mc-inline-code">python -m uvicorn main:app --reload --host 127.0.0.1 --port 8090</code>{' '}
              (ou la valeur de <code className="mc-inline-code">SOURCE_CREDIBILITY_PORT</code>). Si tu viens d’ajouter des
              routes, <strong>redémarre</strong> l’API (ou utilise <code className="mc-inline-code">npm run dev</code> qui
              lance uvicorn avec <code className="mc-inline-code">--reload</code> pour cette API). Avec{' '}
              <code className="mc-inline-code">npm run dev</code>, l’API peut démarrer automatiquement si{' '}
              <code className="mc-inline-code">SOURCE_CREDIBILITY_AUTOSTART=1</code> (défaut). Proxy Vite :{' '}
              <code className="mc-inline-code">/source-cred</code>.
            </>
          )}
        </div>
      )}
      {apiOk === true && groqOk === false && (
        <div className="mc-banner mc-banner-warn" role="status">
          <strong>Groq non configuré.</strong> Ajoute <code className="mc-inline-code">GROQ_API_KEY</code> dans{' '}
          <code className="mc-inline-code">.env</code> (même clé que transcription) et redémarre l’API source — sinon le
          modèle texte utilise un <strong>fallback heuristique</strong>.
        </div>
      )}
      {apiOk === true && (
        <div className="mc-banner mc-banner-info" role="status">
          API Source Credibility joignable
          {groqOk ? ' — Groq actif pour le jugement texte.' : '.'}
        </div>
      )}

      <div className="mc-studio mc-studio-source-cred">
        <div className="mc-panel">
          <h3>Lien du post (optionnel)</h3>
          <p className="mc-muted">
            URL d’<strong>article</strong> avec balises Open Graph (pas de JS côté serveur).{' '}
            <strong>Évite Google Actualités</strong> : ce domaine est bloqué ici (404 / pas d’OG pour les bots) — copie
            le lien direct du journal. Instagram / X donnent souvent une légende vide : colle le texte à la main si besoin.
          </p>
          <details className="mc-source-cred-examples">
            <summary>
              <span className="mc-placeholder-hint">
                Exemples d’URL pour tester (dépôts, packages, docs, wiki) — bouton <strong>Remplir</strong> puis « Extraire
                la légende ». <strong>Presse</strong> : URL d’un vrai article (barre d’adresse), pas une page « test ».{' '}
                <strong>Instagram / TikTok / X</strong> : souvent pas d’OG dans le HTML — colle la légende dans « Texte à
                évaluer ». Les lignes « Exercice » (liens d’arnaque fictifs) fonctionnent même si le DNS échoue : analyse
                sur l’URL + texte synthétique.
              </span>
            </summary>
            <ul className="mc-source-cred-example-list">
              {SOURCE_CRED_EXAMPLE_URLS.map(({ label, url }) => (
                <li key={url}>
                  <span className="mc-source-cred-example-label">{label}</span>
                  <code className="mc-inline-code mc-source-cred-example-url">{url}</code>
                  <button
                    type="button"
                    className="mc-btn mc-btn-ghost mc-source-cred-example-fill"
                    onClick={() => setPostUrl(url)}
                    disabled={busy}
                  >
                    Remplir
                  </button>
                </li>
              ))}
            </ul>
          </details>
          <input
            type="url"
            className="mc-input-url"
            value={postUrl}
            onChange={(e) => setPostUrl(e.target.value)}
            placeholder="https://github.com/… ou article de presse (URL réelle)"
            inputMode="url"
            autoComplete="off"
            aria-label="Lien du post à analyser"
          />
          <button
            type="button"
            className="mc-btn mc-btn-primary"
            style={{ marginTop: 12 }}
            onClick={analyzeFromPostUrl}
            disabled={busy || !postUrl.trim()}
          >
            {loading === 'post' ? 'Téléchargement et analyse…' : 'Extraire la légende et analyser'}
          </button>

          <div className="mc-source-cred-divider" />

          <h3>Texte à évaluer</h3>
          <p className="mc-muted">Colle un post, une légende ou un extrait (obligatoire pour l’analyse manuelle).</p>
          <textarea
            className="mc-textarea"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Ex. SHOCKING!!! You will not believe what they hid - act now limited offer…"
            rows={6}
            maxLength={50_000}
            aria-label="Texte pour analyse de crédibilité"
          />
          <label className="mc-select-label" style={{ marginTop: 14 }}>
            <span>URL de la source (optionnel)</span>
            <input
              type="url"
              className="mc-input-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
              inputMode="url"
              autoComplete="off"
              aria-label="URL optionnelle"
            />
          </label>
          <button
            type="button"
            className="mc-btn mc-btn-primary"
            style={{ marginTop: 16 }}
            onClick={analyze}
            disabled={busy || !text.trim()}
          >
            {loading === 'manual' ? 'Analyse…' : 'Analyser la source'}
          </button>

          <div className="mc-source-cred-divider" />

          <h3>Pipeline multi-modal (CLIP + source + fusion)</h3>
          <p className="mc-muted">
            Utilise la <strong>même légende</strong> que ci-dessus et l’<strong>URL source</strong> optionnelle. Nécessite{' '}
            <strong>TrustLens</strong> sur le port 8000 (<code className="mc-inline-code">TRUSTLENS_INTERNAL_URL</code>{' '}
            côté API source si besoin).
          </p>
          <label className="mc-file-label" style={{ display: 'block', marginTop: 8 }}>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="mc-file-input"
              onChange={(e) => setFullImage(e.target.files?.[0] ?? null)}
            />
            <span className="mc-btn mc-btn-ghost">{fullImage ? fullImage.name : 'Choisir une image'}</span>
          </label>
          <button
            type="button"
            className="mc-btn mc-btn-primary"
            style={{ marginTop: 12 }}
            onClick={analyzeFullPipeline}
            disabled={busy || !fullImage || !text.trim()}
          >
            {loading === 'full' ? 'CLIP + source + Groq…' : 'Lancer l’analyse complète'}
          </button>
        </div>

        <div className="mc-panel">
          <h3>Résultat</h3>
          {error && (
            <div className="mc-banner mc-banner-error" role="alert">
              {error}
            </div>
          )}
          {!error && !result && !fullResult && !loading && !batchLoading && (
            <p className="mc-placeholder-hint">
              Verdict source (Trusted / Suspicious / High Risk) ou résultat pipeline complet (Trusted / Suspicious /
              Misleading) selon l’action.
            </p>
          )}
          {(loading || batchLoading) && (
            <p className="mc-placeholder-hint">
              {batchLoading
                ? 'Veille batch : extraction par URL, scoring Groq/heuristiques, génération CSV/PDF…'
                : loading === 'post'
                  ? 'Récupération de la page, extraction og:description / meta, puis scoring…'
                  : loading === 'full'
                    ? 'TrustLens (CLIP) + crédibilité source + fusion + explication Groq…'
                    : 'Heuristiques URL + texte + Groq (ou fallback) + avocat du diable…'}
            </p>
          )}
          {fullResult && (
            <div className="mc-source-cred-full" role="region" aria-label="Analyse multi-modale">
              <h4 className="mc-source-cred-subtitle">Verdict fusionné (image + source)</h4>
              <div className="mc-result-header" style={{ marginBottom: 12, gap: 12, flexWrap: 'wrap' }}>
                <span className={`mc-badge ${trustBadgeClass(fullResult.final_verdict)}`}>{fullResult.final_verdict}</span>
                <span className="mc-muted" style={{ fontSize: '0.88rem' }}>
                  Confiance combinée : <strong>{pct(fullResult.confidence)} %</strong>
                </span>
              </div>
              {fullResult.cross_module_flags.length > 0 ? (
                <p className="mc-banner mc-banner-warn" style={{ fontSize: '0.84rem', marginBottom: 12 }}>
                  {fullResult.cross_module_flags.join(' · ')}
                </p>
              ) : null}
              <h4 className="mc-source-cred-subtitle" style={{ marginTop: 4 }}>
                Synthèse — agent <code className="mc-inline-code">narrator</code> (Groq)
              </h4>
              <p className="mc-muted mc-text-meta" style={{ marginTop: -4, marginBottom: 10, fontSize: '0.8rem' }}>
                Dernière étape du pipeline <code className="mc-inline-code">/analyze-full</code> : interprétation
                combinée (CLIP + source + fusion), affichée ici sous forme de paragraphe.
              </p>
              <p className="mc-source-cred-explanation">{fullResult.explanation}</p>
              <DevilAdvocatePanel
                da={fullResult.devil_advocate ?? fullResult.source.details.devil_advocate}
              />
              <p className="mc-muted" style={{ fontSize: '0.82rem', marginTop: 8 }}>
                <strong>Fusion :</strong> {fullResult.fusion_reasoning}
              </p>
              <p className="mc-muted" style={{ fontSize: '0.8rem', marginTop: 8 }}>
                Contexte CLIP : <strong>{String(fullResult.context.status ?? '—')}</strong> (score{' '}
                {typeof fullResult.context.context_score === 'number'
                  ? pct(fullResult.context.context_score as number)
                  : '—'}
                %)
              </p>
            </div>
          )}
          {result && (
            <div className="mc-source-cred-result">
              {postExtraction ? (
                <div className="mc-source-cred-extraction" role="region" aria-label="Légende extraite">
                  <h4 className="mc-source-cred-subtitle">Légende extraite du lien</h4>
                  <p className="mc-muted" style={{ fontSize: '0.82rem', marginBottom: 8 }}>
                    Champ meta : <code className="mc-inline-code">{postExtraction.snippet_source}</code>
                    {postExtraction.title ? (
                      <>
                        {' '}
                        · titre : <strong>{postExtraction.title}</strong>
                      </>
                    ) : null}
                  </p>
                  {postExtraction.note ? (
                    <p className="mc-banner mc-banner-warn" style={{ marginBottom: 10, fontSize: '0.85rem' }}>
                      {postExtraction.note}
                    </p>
                  ) : null}
                  <p className="mc-source-cred-caption-preview">{postExtraction.caption_extracted}</p>
                  <p className="mc-muted" style={{ fontSize: '0.78rem', marginTop: 8 }}>
                    URL :{' '}
                    <a href={postExtraction.post_url} target="_blank" rel="noopener noreferrer">
                      {postExtraction.post_url}
                    </a>
                  </p>
                </div>
              ) : null}
              <div className="mc-result-header" style={{ marginBottom: 16, alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span className={`mc-badge ${trustBadgeClass(result.source_trust)}`}>{result.source_trust}</span>
                <span className="mc-muted" style={{ fontSize: '0.88rem' }}>
                  Confiance : <strong>{result.confidence_level}</strong> · risque global :{' '}
                  <strong>{pct(result.risk_score)} %</strong>
                </span>
              </div>
              <div
                className="mc-score-bar"
                role="progressbar"
                aria-valuenow={pct(result.risk_score)}
                aria-valuemin={0}
                aria-valuemax={100}
                style={{ marginBottom: 16 }}
              >
                <div
                  className="mc-score-bar-fill"
                  style={{
                    width: `${pct(result.risk_score)}%`,
                    background:
                      result.risk_score >= 0.6
                        ? 'linear-gradient(90deg, #fb7185, #f43f5e)'
                        : result.risk_score >= 0.3
                          ? 'linear-gradient(90deg, #fbbf24, #f59e0b)'
                          : undefined,
                  }}
                />
              </div>
              <p className="mc-source-cred-explanation">{result.explanation}</p>
              <DevilAdvocatePanel da={result.details.devil_advocate} />
              <h4 className="mc-source-cred-subtitle">Détail des scores</h4>
              <div className="mc-resemble-table" style={{ borderRadius: 'var(--mc-radius-sm)', overflow: 'hidden' }}>
                <div className="mc-resemble-table-row">
                  <span className="mc-resemble-table-label">RISQUE URL</span>
                  <span className="mc-resemble-table-value">{pct(result.details.url_risk)} %</span>
                </div>
                <div className="mc-resemble-table-row">
                  <span className="mc-resemble-table-label">RISQUE TEXTE (COMBINÉ)</span>
                  <span className="mc-resemble-table-value">{pct(result.details.text_risk)} %</span>
                </div>
                {result.details.text_behavior_risk != null && (
                  <div className="mc-resemble-table-row">
                    <span className="mc-resemble-table-label">STYLE / COMPORTEMENT</span>
                    <span className="mc-resemble-table-value">{pct(result.details.text_behavior_risk)} %</span>
                  </div>
                )}
                {(result.details.groq_label != null || result.details.llm_simulated_tier != null) && (
                  <div className="mc-resemble-table-row">
                    <span className="mc-resemble-table-label">GROQ (TEXTE)</span>
                    <span className="mc-resemble-table-value">
                      {result.details.groq_label ?? result.details.llm_simulated_tier}
                      {result.details.groq_confidence != null
                        ? ` · conf. ${pct(result.details.groq_confidence)} %`
                        : result.details.llm_simulated_risk != null
                          ? ` (${pct(result.details.llm_simulated_risk)} % risque)`
                          : ''}
                      {result.details.groq_fallback ? ' · fallback' : ''}
                      {result.details.groq_model ? (
                        <>
                          {' '}
                          <code className="mc-inline-code">{result.details.groq_model}</code>
                        </>
                      ) : null}
                    </span>
                  </div>
                )}
                {result.details.groq_reason != null && String(result.details.groq_reason).trim() !== '' && (
                  <div className="mc-resemble-table-row">
                    <span className="mc-resemble-table-label">RAISON LLM</span>
                    <span className="mc-resemble-table-value">{String(result.details.groq_reason)}</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="mc-panel mc-source-cred-batch-span" id="source-cred-batch-watch">
          <p className="mc-banner mc-banner-info" role="note" style={{ fontSize: '0.88rem', marginBottom: 14 }}>
            <strong>Automatisation</strong> — Au lieu d’analyser <strong>chaque URL une par une</strong> (« Extraire la
            légende » à la main pour chaque lien), tu lances <strong>un seul traitement</strong> sur une{' '}
            <strong>liste</strong> ou un <strong>flux RSS</strong> : le serveur enchaîne les pages pour toi et sort un{' '}
            <strong>tableau</strong> (export CSV/PDF).
          </p>
          <h3>Veille batch (URLs + RSS)</h3>
          <p className="mc-muted">
            Colle une <strong>liste d’URLs</strong> (une par ligne) et/ou l’URL d’un <strong>flux RSS/Atom</strong>. Chaque
            lien est traité comme « Extraire la légende » + score (plafonné pour la démo). Export{' '}
            <strong>CSV</strong> et <strong>PDF</strong> pour jury. Compte un appel Groq par URL (peut prendre 1–2 min
            pour ~15 liens).
          </p>
          <label className="mc-select-label" style={{ display: 'block', marginTop: 10 }}>
            <span>URLs (une par ligne)</span>
            <textarea
              className="mc-textarea"
              value={batchUrlsText}
              onChange={(e) => setBatchUrlsText(e.target.value)}
              placeholder={'https://github.com/facebook/react\nhttps://www.npmjs.com/package/typescript'}
              rows={5}
              maxLength={50_000}
              disabled={busy}
              aria-label="Liste d’URLs pour veille batch"
            />
          </label>
          <label className="mc-select-label" style={{ display: 'block', marginTop: 12 }}>
            <span>Flux RSS ou Atom (optionnel)</span>
            <input
              type="url"
              className="mc-input-url"
              value={batchRss}
              onChange={(e) => setBatchRss(e.target.value)}
              placeholder="https://feeds.bbci.co.uk/news/rss.xml"
              disabled={busy}
              aria-label="URL du flux RSS"
            />
          </label>
          <p className="mc-muted mc-text-meta" style={{ marginTop: 10, marginBottom: 8 }}>
            Raccourcis test : si tu vois une erreur DNS (<code className="mc-inline-code">getaddrinfo</code>), le
            serveur Python n’atteint pas Internet — utilise <strong>URLs seulement</strong> (sans RSS) ou corrige
            réseau/pare-feu.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            <button
              type="button"
              className="mc-btn mc-btn-ghost"
              onClick={fillBatchDemoUrlsOnly}
              disabled={busy}
            >
              Remplir démo (URLs seulement)
            </button>
            <button
              type="button"
              className="mc-btn mc-btn-ghost"
              onClick={fillBatchDemoRssOnly}
              disabled={busy}
            >
              Remplir démo (flux RSS)
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center', marginTop: 12 }}>
            <label className="mc-muted" style={{ fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: 8 }}>
              Max. URLs
              <input
                type="number"
                min={1}
                max={40}
                value={batchMax}
                onChange={(e) => setBatchMax(Math.min(40, Math.max(1, Number(e.target.value) || 15)))}
                style={{ width: 64 }}
                disabled={busy}
                aria-label="Nombre maximum d’URLs"
              />
            </label>
            <label className="mc-muted" style={{ fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={batchIncludePdf}
                onChange={(e) => setBatchIncludePdf(e.target.checked)}
                disabled={busy}
              />
              Inclure PDF (base64)
            </label>
          </div>
          <button
            type="button"
            className="mc-btn mc-btn-primary"
            style={{ marginTop: 14 }}
            onClick={runBatchWatchCb}
            disabled={busy}
          >
            {batchLoading ? 'Analyse batch en cours…' : 'Lancer la veille batch'}
          </button>
          {batchError ? (
            <div className="mc-banner mc-banner-error" role="alert" style={{ marginTop: 12 }}>
              {batchError}
            </div>
          ) : null}
          {batchData ? (
            <div className="mc-batch-watch-results" style={{ marginTop: 18 }}>
              <p className="mc-muted" style={{ fontSize: '0.85rem', marginBottom: 10 }}>
                Généré : <code className="mc-inline-code">{batchData.generated_at}</code> · {batchData.rows.length}{' '}
                ligne(s)
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                <button
                  type="button"
                  className="mc-btn mc-btn-ghost"
                  onClick={() =>
                    downloadCsvFile(`trustlens-veille-${batchData.generated_at.slice(0, 10)}.csv`, batchData.csv)
                  }
                >
                  Télécharger CSV
                </button>
                {batchData.pdf_base64 ? (
                  <button
                    type="button"
                    className="mc-btn mc-btn-ghost"
                    onClick={() =>
                      downloadPdfFromBase64(
                        `trustlens-veille-${batchData.generated_at.slice(0, 10)}.pdf`,
                        batchData.pdf_base64!,
                      )
                    }
                  >
                    Télécharger PDF
                  </button>
                ) : null}
                {batchData.pdf_error ? (
                  <span className="mc-muted" style={{ fontSize: '0.82rem' }}>
                    PDF : {batchData.pdf_error}
                  </span>
                ) : null}
              </div>
              <div className="mc-batch-table-wrap">
                <table className="mc-batch-table">
                  <thead>
                    <tr>
                      <th>URL</th>
                      <th>Verdict</th>
                      <th>Risque</th>
                      <th>Meta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batchData.rows.map((row) => (
                      <tr key={row.url}>
                        <td>
                          <a href={row.url} target="_blank" rel="noopener noreferrer" className="mc-batch-url">
                            {row.url.length > 72 ? `${row.url.slice(0, 70)}…` : row.url}
                          </a>
                          {row.error ? (
                            <div className="mc-batch-err" title={row.error}>
                              {row.error.slice(0, 120)}
                              {row.error.length > 120 ? '…' : ''}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <span className={`mc-badge ${trustBadgeClass(row.source_trust)}`}>{row.source_trust}</span>
                        </td>
                        <td>{row.risk_score != null ? `${pct(row.risk_score)} %` : '—'}</td>
                        <td>
                          <code className="mc-inline-code" style={{ fontSize: '0.75rem' }}>
                            {row.snippet_source}
                          </code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  )
}
