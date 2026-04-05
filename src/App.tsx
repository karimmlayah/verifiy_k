import { useCallback, useEffect, useState } from 'react'
import './menacraft.css'
import './verifyk-template.css'
import VerifykCursor from './VerifykCursor'
import VerifykMarquee from './VerifykMarquee'
import { explainApiError, formatUserFacingError } from './formatError'
import { ExplainableStatusCard, InputExplainBlock } from './ExplainablePanels'
import { buildExplainableSnapshot } from './explainableLogic'
import SightengineResultPanel from './SightengineResultPanel'
import {
  SIGHTENGINE_RESULT_LEGEND,
  isSightengineResult,
  summarizeSightengine,
  type ScoreRow,
} from './sightengineSummary'
import { isWinstonResult, summarizeWinston, winstonVerdict } from './winstonSummary'
import {
  PANGRAM_RESULT_LEGEND,
  extractPangramWindows,
  isPangramResult,
  pangramVerdict,
  summarizePangram,
  type PangramSummary,
  type PangramWindowRow,
} from './pangramSummary'
import ResembleDetectReport from './ResembleDetectReport'
import { RESEMBLE_RESULT_LEGEND, isResembleResult, summarizeResemble } from './resembleSummary'
import { WINSTON_LANGUAGE_OPTIONS, WINSTON_RESULT_LEGEND, winstonLanguageLabel } from './winstonMeta'
import TrustLensSection from './TrustLensSection'
import SourceCredibilitySection from './SourceCredibilitySection'
import UnifiedPostSection from './UnifiedPostSection'
import {
  buildPart1WhyOneLine,
  fetchUrlAsFile,
  JURY_EXPLAINER_LINES,
  JURY_SAMPLE_IMAGE_URL,
  JURY_SAMPLE_VIDEO_URL,
  openPart1AuthenticityReport,
} from './part1Helpers'

const WINSTON_MIN_SEND = 10
const WINSTON_RECOMMENDED = 300
const PANGRAM_MIN_SEND = 1

type MediaKind = 'image' | 'video' | 'audio' | 'text'
type TextAnalysisProvider = 'winston' | 'pangram'
/** Texte : une seule source à la fois — collage brut ou page web. */
type TextEntryMode = 'paste' | 'url'
/** Image / vidéo : fichier local ou URL du média. */
type MediaEntryMode = 'file' | 'url'
/** Audio : transcription + Winston ou URL Resemble uniquement. */
type AudioEntryMode = 'file' | 'resemble_url'

const KIND_COPY: Record<MediaKind, { title: string; hint: string; accept: string }> = {
  image: {
    title: 'Image',
    hint: 'JPG, PNG, WebP… — modèles genai + deepfake',
    accept: 'image/jpeg,image/png,image/webp,image/gif,image/heic,.jpg,.jpeg,.png,.webp,.gif',
  },
  video: {
    title: 'Vidéo',
    hint: 'MP4, WebM, MOV… — frame → JPEG puis même API que Image (/check.json, genai + deepfake)',
    accept: 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm',
  },
  audio: {
    title: 'Voix / audio',
    hint: 'Fichier → STT + Winston. Ou URL HTTPS publique → Resemble deepfake (RESEMBLE_API_TOKEN). Max. ~25 Mo pour le fichier.',
    accept: 'audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/webm,.mp3,.wav,.m4a,.webm,.ogg',
  },
  text: {
    title: 'Texte',
    hint: 'Colle du texte ou donne une URL d’article/post (HTML). Winston ou Pangram — mêmes API qu’après collage (extraction serveur, pas de JS côté page).',
    accept: '',
  },
}

function NavLogoHex() {
  return (
    <div className="vk-logo-hex" aria-hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 12l2 2 4-4" />
      </svg>
    </div>
  )
}

/** Lit le corps de la réponse ; évite un crash si le proxy renvoie du HTML ou du vide (API arrêtée). */
async function readJsonBody(r: Response): Promise<unknown> {
  const text = await r.text()
  if (!text.trim()) return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(
      `Réponse HTTP ${r.status} : ce n’est pas du JSON (souvent l’API sur le port 8787 ne répond pas). Extrait : ${text.slice(0, 160).replace(/\s+/g, ' ')}`,
    )
  }
}

function ScoreCard({ row }: { row: ScoreRow }) {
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

function PangramResultBlock({ p }: { p: PangramSummary }) {
  const v = pangramVerdict(p)
  const badgeClass =
    v.tone === 'ok' ? 'mc-badge-ok' : v.tone === 'mid' ? 'mc-badge-review' : 'mc-badge-suspicious'
  const humanPct =
    p.fractionHuman != null ? Math.min(100, Math.max(0, Math.round(p.fractionHuman * 100))) : null
  return (
    <div className="mc-winston-card">
      <div className="mc-result-header" style={{ marginBottom: 16 }}>
        <span className={`mc-badge ${badgeClass}`} title="Repère Verifyk (voir clé des indicateurs)">
          {v.label}
        </span>
        <div className="mc-confidence">
          {humanPct != null ? (
            <>
              <div
                className="mc-ring"
                style={{ ['--p' as string]: `${humanPct}%` }}
                role="img"
                aria-label={`Fraction humaine estimée ${humanPct} pour cent`}
                title="fraction_human renvoyée par Pangram (×100 pour affichage %)."
              >
                <div className="mc-ring-inner">{humanPct}%</div>
              </div>
              <div>
                <strong style={{ color: 'var(--mc-heading)', fontSize: '0.95rem' }}>Part « humain » (Pangram)</strong>
                <p className="mc-muted" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
                  fraction_human · IA ~ {p.fractionAi != null ? Math.round(p.fractionAi * 100) : '—'}&nbsp;% · assisté ~{' '}
                  {p.fractionAiAssisted != null ? Math.round(p.fractionAiAssisted * 100) : '—'}&nbsp;%
                </p>
              </div>
            </>
          ) : (
            <div>
              <strong style={{ color: 'var(--mc-heading)', fontSize: '0.95rem' }}>Pangram Labs</strong>
              <p className="mc-muted" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
                {p.headline || p.predictionShort || 'Voir le JSON pour le détail des champs.'}
              </p>
            </div>
          )}
        </div>
      </div>
      <ul className="mc-explain">
        {p.headline && <li title="Titre renvoyé par l’API.">{p.headline}</li>}
        {p.predictionShort && <li>Classification courte : {p.predictionShort}</li>}
        {p.version && <li>Version API : {p.version}</li>}
        {p.prediction && (
          <li title="Texte explicatif renvoyé par Pangram.">
            {p.prediction.length > 280 ? `${p.prediction.slice(0, 280)}…` : p.prediction}
          </li>
        )}
      </ul>
    </div>
  )
}

function PangramWindowsPanel({ rows }: { rows: PangramWindowRow[] }) {
  if (!rows.length) return null
  return (
    <div className="mc-pangram-windows" role="region" aria-label="Segments analysés Pangram">
      <h4 className="mc-pangram-windows-title">Éléments mis en évidence (optionnel)</h4>
      <p className="mc-muted mc-pangram-windows-lead">
        L’API Pangram peut renvoyer des fenêtres sur le texte : étiquette, confiance et extrait — pour repérer les passages
        les plus suspects d’être générés ou assistés par IA.
      </p>
      <ul className="mc-pangram-windows-list">
        {rows.map((row, i) => (
          <li key={i} className="mc-pangram-window-item">
            <div className="mc-pangram-window-meta">
              {row.label ? <span className="mc-badge mc-badge-review">{row.label}</span> : null}
              {row.confidence ? (
                <span className="mc-muted" title="Confiance renvoyée par Pangram">
                  Confiance : {row.confidence}
                </span>
              ) : null}
              {row.startIndex != null && row.endIndex != null ? (
                <span className="mc-muted">
                  Caractères {row.startIndex}–{row.endIndex}
                </span>
              ) : null}
            </div>
            {row.textPreview ? <p className="mc-pangram-window-text">{row.textPreview}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

function WinstonResultBlock({ w }: { w: NonNullable<ReturnType<typeof summarizeWinston>> }) {
  const v = winstonVerdict(w.humanScore)
  const badgeClass =
    v.tone === 'ok' ? 'mc-badge-ok' : v.tone === 'mid' ? 'mc-badge-review' : 'mc-badge-suspicious'
  const langLine = w.language ? winstonLanguageLabel(w.language) ?? w.language : null
  return (
    <div className="mc-winston-card">
      <div className="mc-result-header" style={{ marginBottom: 16 }}>
        <span className={`mc-badge ${badgeClass}`} title="Repère Verifyk (voir clé des indicateurs)">
          {v.label}
        </span>
        <div className="mc-confidence">
          <div
            className="mc-ring"
            style={{ ['--p' as string]: `${w.humanScore}%` }}
            role="img"
            aria-label={`Score humain ${w.humanScore} pour cent`}
            title="Plus le score est haut, plus Winston estime une rédaction humaine (indicatif)."
          >
            <div className="mc-ring-inner">{w.humanScore}%</div>
          </div>
          <div>
            <strong style={{ color: 'var(--mc-heading)', fontSize: '0.95rem' }}>Score humain (Winston AI)</strong>
            <p className="mc-muted" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
              Probabilité estimée de contenu IA ~ {w.aiEstimate}&nbsp;% — outil indicatif.
            </p>
          </div>
        </div>
      </div>
      <ul className="mc-explain">
        {w.readability != null && (
          <li title="Indice de facilité de lecture renvoyé par Winston.">Lisibilité : {w.readability}/100</li>
        )}
        {langLine && <li>Langue : {langLine}</li>}
        {w.version && <li>Version modèle : {w.version}</li>}
        {(w.creditsUsed != null || w.creditsRemaining != null) && (
          <li>
            Crédits Winston : {w.creditsUsed ?? '—'} utilisés · {w.creditsRemaining ?? '—'} restants
          </li>
        )}
      </ul>
    </div>
  )
}

export default function App() {
  const [kind, setKind] = useState<MediaKind>('image')
  const [file, setFile] = useState<File | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<unknown>(null)
  const [error, setError] = useState<string | null>(null)
  const [apiHasKeys, setApiHasKeys] = useState<boolean | null>(null)
  const [apiHasWinston, setApiHasWinston] = useState<boolean | null>(null)
  const [apiHasPangram, setApiHasPangram] = useState<boolean | null>(null)
  const [apiHasTranscription, setApiHasTranscription] = useState<boolean | null>(null)
  const [apiHasResemble, setApiHasResemble] = useState<boolean | null>(null)
  const [resembleUrl, setResembleUrl] = useState('')
  const [textSourceUrl, setTextSourceUrl] = useState('')
  const [textEntryMode, setTextEntryMode] = useState<TextEntryMode>('paste')
  const [mediaSourceUrl, setMediaSourceUrl] = useState('')
  const [mediaEntryMode, setMediaEntryMode] = useState<MediaEntryMode>('file')
  const [audioEntryMode, setAudioEntryMode] = useState<AudioEntryMode>('file')
  const [textInput, setTextInput] = useState('')
  const [textLanguage, setTextLanguage] = useState('auto')
  const [textProvider, setTextProvider] = useState<TextAnalysisProvider>('winston')
  const [compareSeResult, setCompareSeResult] = useState<unknown>(null)
  const [compareSeLoading, setCompareSeLoading] = useState(false)
  const [juryExplainerVisible, setJuryExplainerVisible] = useState(false)
  const [jurySampleLoading, setJurySampleLoading] = useState<false | 'image' | 'video'>(false)

  useEffect(() => {
    fetch('/api/health')
      .then(async (r) => {
        try {
          const data = (await readJsonBody(r)) as {
            hasKeys?: boolean
            hasWinston?: boolean
            hasPangram?: boolean
            hasResemble?: boolean
            hasTranscription?: boolean
          }
          setApiHasKeys(Boolean(data?.hasKeys))
          setApiHasWinston(Boolean(data?.hasWinston))
          setApiHasPangram(Boolean(data?.hasPangram))
          setApiHasResemble(Boolean(data?.hasResemble))
          setApiHasTranscription(Boolean(data?.hasTranscription))
        } catch {
          setApiHasKeys(false)
          setApiHasWinston(false)
          setApiHasPangram(false)
          setApiHasResemble(false)
          setApiHasTranscription(false)
        }
      })
      .catch(() => {
        setApiHasKeys(false)
        setApiHasWinston(false)
        setApiHasPangram(false)
        setApiHasResemble(false)
        setApiHasTranscription(false)
      })
  }, [])

  const onFile = useCallback((f: File | null) => {
    setFile(f)
    if (f) setMediaSourceUrl('')
    setResult(null)
    setError(null)
    setCompareSeResult(null)
  }, [])

  const runAnalyzeRequest = useCallback((r: Response, data: unknown) => {
    setResult(data)
    if (!r.ok) {
      const body = data as Record<string, unknown>
      const msg = formatUserFacingError(body)
      const base = msg && msg !== '{}' ? msg : `Erreur HTTP ${r.status}`
      const detail = typeof body.detail === 'string' && body.detail.trim() ? body.detail.trim() : ''
      setError(detail ? `${base}\n\n${detail}` : base)
      return
    }
    const rec = data as { status?: string }
    if (!isWinstonResult(data) && !isPangramResult(data) && !isResembleResult(data) && rec.status === 'failure') {
      const sum = summarizeSightengine(data)
      setError(sum.errorMessage || 'Sightengine a refusé l’analyse.')
    }
  }, [])

  const runCompareSightengine = useCallback(async () => {
    if (!file || (kind !== 'image' && kind !== 'video')) return
    setCompareSeLoading(true)
    setCompareSeResult(null)
    setError(null)
    try {
      const fd = new FormData()
      fd.append('kind', kind)
      fd.append('file', file)
      fd.append('sightengine_models', 'genai')
      const r = await fetch('/api/analyze', { method: 'POST', body: fd })
      const data = await readJsonBody(r)
      setCompareSeResult(data)
      if (!r.ok) {
        const body = data as Record<string, unknown>
        const msg = formatUserFacingError(body)
        const base = msg && msg !== '{}' ? msg : `Erreur HTTP ${r.status}`
        setError(`Comparaison : ${base}`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setCompareSeLoading(false)
    }
  }, [file, kind])

  const analyze = useCallback(async () => {
    setLoading(true)
    setError(null)
    setResult(null)
    setCompareSeResult(null)
    try {
      if (kind === 'text') {
        const fromUrl = textEntryMode === 'url'
        const urlTrim = textSourceUrl.trim()
        const t = textInput.trim()
        const minSend = textProvider === 'pangram' ? PANGRAM_MIN_SEND : WINSTON_MIN_SEND
        if (fromUrl) {
          if (!urlTrim) {
            setError('Colle une URL HTTPS de page (article ou post) à analyser.')
            setLoading(false)
            return
          }
        } else if (t.length < minSend) {
          setError(textProvider === 'pangram' ? 'Saisis au moins un caractère.' : `Saisis au moins ${WINSTON_MIN_SEND} caractères.`)
          setLoading(false)
          return
        }
        const r = await fetch('/api/analyze-text', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: fromUrl ? '' : t,
            source_url: fromUrl ? urlTrim : undefined,
            language: textLanguage,
            provider: textProvider,
          }),
        })
        const data = await readJsonBody(r)
        runAnalyzeRequest(r, data)
      } else {
        if (kind === 'audio') {
          const ru = resembleUrl.trim()
          if (audioEntryMode === 'resemble_url') {
            if (!ru) {
              setError('Saisis une URL HTTPS publique du fichier audio pour Resemble.')
              setLoading(false)
              return
            }
          } else if (!file) {
            setError('Choisis un fichier audio pour transcription + analyse Winston.')
            setLoading(false)
            return
          }
          const fd = new FormData()
          fd.append('kind', kind)
          fd.append('language', textLanguage)
          if (audioEntryMode === 'resemble_url') {
            fd.append('resemble_url', ru)
          } else {
            if (file) fd.append('file', file)
          }
          const r = await fetch('/api/analyze', { method: 'POST', body: fd })
          const data = await readJsonBody(r)
          runAnalyzeRequest(r, data)
        } else {
          const mu = mediaSourceUrl.trim()
          if (mediaEntryMode === 'url') {
            if (!mu) {
              setError(`Colle une URL HTTPS publique du fichier ${kind === 'video' ? 'vidéo' : 'image'}.`)
              setLoading(false)
              return
            }
          } else if (!file) {
            setLoading(false)
            return
          }
          const fd = new FormData()
          fd.append('kind', kind)
          if (mediaEntryMode === 'url') {
            fd.append('media_url', mu)
          } else if (file) {
            fd.append('file', file)
          }
          const r = await fetch('/api/analyze', { method: 'POST', body: fd })
          const data = await readJsonBody(r)
          runAnalyzeRequest(r, data)
        }
      }
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e)
      const isNetwork =
        /failed to fetch|networkerror|load failed|fetch/i.test(raw) ||
        raw.includes('Connexion') /* some locales */
      setError(
        isNetwork
          ? `${raw}\n\n` +
              'Cause fréquente : l’API Express n’écoute pas (ou mauvais port). Utilise `npm run dev` (pas seulement `vite`). ' +
              'Vérifie dans le terminal la ligne [menacraft-api] et que `API_PORT` dans .env = port du proxy dans vite.config.ts.'
          : `${raw}\n\n` +
              'Si le message parle du port : lance `npm run dev` ou aligne API_PORT (.env) avec le proxy Vite.',
      )
    } finally {
      setLoading(false)
    }
  }, [
    file,
    kind,
    resembleUrl,
    audioEntryMode,
    textSourceUrl,
    textEntryMode,
    mediaSourceUrl,
    mediaEntryMode,
    textInput,
    textLanguage,
    textProvider,
    runAnalyzeRequest,
  ])

  const summary = result ? summarizeSightengine(result) : null
  const winston = result ? summarizeWinston(result) : null
  const pangram = result ? summarizePangram(result) : null
  const resemble = result ? summarizeResemble(result) : null
  const showScores = Boolean(summary && summary.rows.length > 0)
  const showSightenginePanel = Boolean(showScores && result && isSightengineResult(result) && summary?.ok)
  const showWinston = Boolean(winston && !error)
  const showPangram = Boolean(pangram && !error)
  const pangramWindows = result ? extractPangramWindows(result) : []
  const showPangramWindows = Boolean(showPangram && pangramWindows.length > 0)
  const showResemble = Boolean(resemble && !error)

  const compareSummary = compareSeResult ? summarizeSightengine(compareSeResult) : null
  const showCompareBlock = Boolean(
    (kind === 'image' || kind === 'video') &&
      showSightenginePanel &&
      compareSeResult &&
      isSightengineResult(compareSeResult) &&
      compareSummary?.ok &&
      compareSummary.rows.length > 0,
  )

  const whyLine =
    !loading && !error && result != null ? buildPart1WhyOneLine(kind, result, pangramWindows) : null

  const sightModelsMain =
    result &&
    typeof result === 'object' &&
    typeof (result as { menacraft_sightengine_models?: string }).menacraft_sightengine_models === 'string'
      ? (result as { menacraft_sightengine_models: string }).menacraft_sightengine_models.trim()
      : null
  const sightModelsCompare =
    compareSeResult &&
    typeof compareSeResult === 'object' &&
    typeof (compareSeResult as { menacraft_sightengine_models?: string }).menacraft_sightengine_models === 'string'
      ? (compareSeResult as { menacraft_sightengine_models: string }).menacraft_sightengine_models.trim()
      : null

  useEffect(() => {
    if (loading || error || result == null || !isResembleResult(result)) return
    const timer = window.setTimeout(() => {
      document.getElementById('mc-resemble-report-anchor')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [loading, error, result])

  useEffect(() => {
    if (loading || error || result == null || !isSightengineResult(result)) return
    const s = summarizeSightengine(result)
    if (!s.ok || s.rows.length === 0) return
    const timer = window.setTimeout(() => {
      document.getElementById('mc-sightengine-report-anchor')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [loading, error, result])

  const indicatorLegend =
    kind === 'audio'
      ? isResembleResult(result)
        ? RESEMBLE_RESULT_LEGEND
        : WINSTON_RESULT_LEGEND
      : isPangramResult(result)
        ? PANGRAM_RESULT_LEGEND
        : isWinstonResult(result)
          ? WINSTON_RESULT_LEGEND
          : textProvider === 'pangram'
            ? PANGRAM_RESULT_LEGEND
            : WINSTON_RESULT_LEGEND
  const resultPanelLegend =
    kind === 'image' || kind === 'video' ? SIGHTENGINE_RESULT_LEGEND : indicatorLegend
  const winstonPadded = Boolean(
    result &&
      typeof result === 'object' &&
      (result as { menacraft_winston_text_padded?: boolean }).menacraft_winston_text_padded,
  )
  const part1FetchedTextUrl =
    result &&
    typeof result === 'object' &&
    typeof (result as { menacraft_source_url?: string }).menacraft_source_url === 'string'
      ? (result as { menacraft_source_url: string }).menacraft_source_url.trim()
      : ''
  const part1FetchedMediaUrl =
    result &&
    typeof result === 'object' &&
    typeof (result as { menacraft_fetched_media_url?: string }).menacraft_fetched_media_url === 'string'
      ? (result as { menacraft_fetched_media_url: string }).menacraft_fetched_media_url.trim()
      : ''
  const explainSnapshot =
    !loading && (result != null || (error != null && error !== ''))
      ? buildExplainableSnapshot(
          kind,
          textProvider,
          result,
          error,
          summary,
          winston,
          pangram,
          winstonPadded,
        )
      : null
  const showLegacyErrorBanner = Boolean(error) && explainSnapshot?.tone !== 'error'
  const audioTranscript =
    result &&
    typeof result === 'object' &&
    typeof (result as { menacraft_audio_transcript?: string }).menacraft_audio_transcript === 'string'
      ? (result as { menacraft_audio_transcript: string }).menacraft_audio_transcript
      : null
  const transcriptionProviderLabel = (() => {
    if (!result || typeof result !== 'object') return null
    const p = (result as { menacraft_transcription_provider?: string }).menacraft_transcription_provider
    if (p === 'groq') return 'Groq'
    if (p === 'huggingface') return 'Hugging Face'
    if (p === 'openai') return 'OpenAI'
    return null
  })()

  return (
    <div className="mc-app vk-app">
      <VerifykCursor />
      <div className="vk-grain" aria-hidden />
      <div className="mc-mesh" aria-hidden />
      <div className="mc-grid" aria-hidden />

      <nav className="vk-nav" aria-label="Navigation principale">
        <div className="vk-nav-inner">
          <a
            href="#"
            className="vk-nav-brand"
            onClick={(e) => {
              e.preventDefault()
              window.scrollTo({ top: 0, behavior: 'smooth' })
            }}
          >
            <NavLogoHex />
            Verify<span className="vk-logo-accent">k</span>
          </a>
          <ul className="vk-nav-links">
            <li>
              <a href="#vision">Produit</a>
            </li>
            <li>
              <a href="#etape1">Médias</a>
            </li>
            <li>
              <a href="#partie2-trustlens">Contexte</a>
            </li>
            <li>
              <a href="#partie3-source-credibility">Source</a>
            </li>
            <li>
              <a href="#suite">Feuille de route</a>
            </li>
          </ul>
          <button
            type="button"
            className="vk-nav-cta"
            onClick={() => document.getElementById('etape1')?.scrollIntoView({ behavior: 'smooth' })}
          >
            Analyser
          </button>
        </div>
      </nav>

      <section className="vk-hero" aria-labelledby="hero-title">
        <div className="vk-hero-grid" aria-hidden />
        <div className="vk-hero-orb o1" aria-hidden />
        <div className="vk-hero-orb o2" aria-hidden />
        <div className="vk-hero-orb o3" aria-hidden />
        <div className="vk-hero-inner">
          <div className="vk-hero-badge">
            <span className="vk-hero-badge-dot" aria-hidden />
            Vérification assistée par IA
          </div>
          <h1 id="hero-title">
            Trust <em>Nothing.</em>
            <br />
            Verify <em>Everything.</em>
          </h1>
          <p className="vk-hero-tagline" lang="fr">
            Ne croyez pas les <em>apparences.</em>
            <br />
            Vérifiez les <em>signaux.</em>
          </p>
          <p className="vk-hero-sub">
            Image, vidéo, voix, texte : des scores explicables (probabilités, pas des verdicts juridiques). Cohérence
            image–légende (CLIP), crédibilité de la source — les clés API restent sur votre serveur.
          </p>
          <div className="vk-hero-actions">
            <button
              type="button"
              className="vk-btn-cut vk-btn-cut-primary"
              onClick={() => document.getElementById('etape1')?.scrollIntoView({ behavior: 'smooth' })}
            >
              Lancer une analyse
            </button>
            <button
              type="button"
              className="vk-btn-cut vk-btn-cut-ghost"
              onClick={() => document.getElementById('vision')?.scrollIntoView({ behavior: 'smooth' })}
            >
              Comment ça marche
            </button>
          </div>
          <div className="vk-hero-stats" role="list">
            <div className="vk-stat" role="listitem">
              <div className="vk-stat-num">4</div>
              <div className="vk-stat-label">Canaux médias</div>
            </div>
            <div className="vk-stat" role="listitem">
              <div className="vk-stat-num">3</div>
              <div className="vk-stat-label">Axes produit</div>
            </div>
            <div className="vk-stat" role="listitem">
              <div className="vk-stat-num">∞</div>
              <div className="vk-stat-label">API orchestrées</div>
            </div>
            <div className="vk-stat" role="listitem">
              <div className="vk-stat-num">0</div>
              <div className="vk-stat-label">Clé exposée au client</div>
            </div>
          </div>
        </div>
      </section>

      <VerifykMarquee />

      <div className="mc-wrap">
        <section id="vision" className="mc-section" aria-labelledby="vision-title">
          <div className="mc-section-head">
            <div className="vk-section-label">Produit</div>
            <h2 className="vk-section-title" id="vision-title">
              Comment <em>Verifyk</em> lit la réalité
            </h2>
            <p>
              Verifyk orchestre plusieurs modèles pour signaler génération IA, deepfake ou voix synthétique, avec des scores
              de confiance (probabilités, pas des verdicts juridiques). Les incohérences sont rendues lisibles par des
              barres, segments et métadonnées quand les API les exposent.
            </p>
          </div>
          <div className="vk-axes-grid">
            <div className="vk-axis-card">
              <div className="vk-axis-num">AXE / 01</div>
              <strong>Scores de confiance</strong>
              <span>
                Chaque mode expose des probabilités ou indices renvoyés par les API (genai, deepfake, détection texte/voix).
                Ce sont des estimations statistiques, pas une preuve d’origine.
              </span>
            </div>
            <div className="vk-axis-card">
              <div className="vk-axis-num">AXE / 02</div>
              <strong>Sécurité des clés</strong>
              <span>
                Sightengine, Resemble, transcription, Winston et Pangram : les clés restent côté serveur dans{' '}
                <code className="mc-inline-code">.env</code>, jamais exposées au navigateur.
              </span>
            </div>
            <div className="vk-axis-card">
              <div className="vk-axis-num">AXE / 03</div>
              <strong>Évolutif</strong>
              <span>
                Chaîne médias → contexte image–légende → crédibilité source ; file d’attente vidéo et rappels asynchrones en
                perspective.
              </span>
            </div>
            <div className="vk-axis-card">
              <div className="vk-axis-num">AXE / 04</div>
              <strong>Transparence</strong>
              <span>En cas d’échec API, le message d’erreur et le corps de réponse aident au débogage.</span>
            </div>
          </div>
        </section>

        <section id="etape1" className="mc-section" aria-labelledby="etape1-title">
          <div className="mc-section-head">
            <div className="vk-section-label">Live · Studio</div>
            <h2 className="vk-section-title" id="etape1-title">
              Médias &amp; <em>texte</em>
            </h2>
            <p>
              Image / vidéo : Sightengine (<code className="mc-inline-code">genai + deepfake</code>, frame vidéo →{' '}
              <code className="mc-inline-code">check.json</code>) ; tu peux aussi coller une <strong>URL publique</strong> du
              fichier (téléchargement côté serveur). Voix : transcription → Winston, ou URL HTTPS → Resemble. Texte / posts
              : collage ou <strong>URL de page HTML</strong> → extraction puis Winston ou Pangram v3 (
              <code className="mc-inline-code">PANGRAM_API_KEY</code>) — Winston dès {WINSTON_MIN_SEND} car. (idéal{' '}
              {WINSTON_RECOMMENDED}+), Pangram accepte aussi de courts extraits.
            </p>
            <details className="mc-authenticity-details">
              <summary>Content authenticity — objectifs &amp; couverture (étape 1)</summary>
              <div className="mc-authenticity-body">
                <table className="mc-authenticity-table">
                  <thead>
                    <tr>
                      <th scope="col">Objectif</th>
                      <th scope="col">Couvert aujourd’hui</th>
                      <th scope="col">Limite / suite</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Détecter image IA / deepfake</td>
                      <td>Sightengine genai + deepfake sur fichier image</td>
                      <td>Pas de heatmap intégrée à l’UI ; pas de détection de retouche « classique » hors signaux modèle</td>
                    </tr>
                    <tr>
                      <td>Détecter vidéo manipulée / IA</td>
                      <td>Une frame extraite → même analyse que photo</td>
                      <td>Pas d’analyse temporelle sur toute la durée dans cette étape</td>
                    </tr>
                    <tr>
                      <td>Détecter audio synthétique / deepfake voix</td>
                      <td>Resemble (URL publique) ; STT + Winston = signal sur le transcript, pas sur la voix brute</td>
                      <td>Resemble nécessite URL HTTPS joignable par leurs serveurs</td>
                    </tr>
                    <tr>
                      <td>Texte / posts / docs générés ou assistés IA</td>
                      <td>
                        Winston ou Pangram sur texte collé ; ou URL d’une page HTML : le serveur extrait le texte visible puis
                        même analyse
                      </td>
                      <td>
                        Pas d’upload PDF/DOC natif ; pages très dynamiques (tout en JS) peuvent renvoyer peu de texte — coller
                        l’extrait si besoin
                      </td>
                    </tr>
                    <tr>
                      <td>Score de confiance</td>
                      <td>Barres et % Sightengine ; anneaux / scores Winston &amp; Pangram ; métriques Resemble</td>
                      <td>Pas un score unique « authenticité globale » multi-médias</td>
                    </tr>
                    <tr>
                      <td>Mettre en évidence zones / passages suspects</td>
                      <td>Liste des fenêtres Pangram quand l’API les renvoie</td>
                      <td>Image : pas de surlignage pixel dans l’UI ; voir JSON / futures intégrations API</td>
                    </tr>
                  </tbody>
                </table>
                <p className="mc-muted mc-authenticity-foot">
                  « Manipulation qui altère la réalité » au sens large (retouche journalistique, montage) n’est pas entièrement
                  couverte : les modèles ciblent surtout génération IA et indices deepfake / texte machine selon les
                  fournisseurs.
                </p>
              </div>
            </details>
          </div>

          {apiHasKeys === false && (kind === 'image' || kind === 'video') && (
            <div className="mc-banner mc-banner-warn" role="status">
              <strong>Sightengine (image / vidéo).</strong> Copie <code className="mc-inline-code">.env.example</code> vers{' '}
              <code className="mc-inline-code">.env</code> et renseigne{' '}
              <code className="mc-inline-code">SIGHTENGINE_API_USER</code> et{' '}
              <code className="mc-inline-code">SIGHTENGINE_API_SECRET</code>, puis relance{' '}
              <code className="mc-inline-code">npm run dev</code>.
            </div>
          )}

          {(((kind === 'text' && textProvider === 'winston') ||
            (kind === 'audio' && audioEntryMode === 'file')) &&
            apiHasWinston === false) && (
            <div className="mc-banner mc-banner-warn" role="status">
              <strong>Winston AI.</strong> Ajoute <code className="mc-inline-code">WINSTON_API_KEY</code> dans{' '}
              <code className="mc-inline-code">.env</code> (clé API depuis{' '}
              <a href="https://dev.gowinston.ai/" target="_blank" rel="noreferrer">
                dev.gowinston.ai
              </a>
              ), puis redémarre l’API.
            </div>
          )}

          {kind === 'audio' && audioEntryMode === 'resemble_url' && resembleUrl.trim() && apiHasResemble === false && (
            <div className="mc-banner mc-banner-warn" role="status">
              <strong>Resemble AI.</strong> Ajoute <code className="mc-inline-code">RESEMBLE_API_TOKEN</code> dans{' '}
              <code className="mc-inline-code">.env</code> (token sur{' '}
              <a href="https://app.resemble.ai/account/api" target="_blank" rel="noreferrer">
                app.resemble.ai
              </a>
              ). Optionnel : <code className="mc-inline-code">RESEMBLE_AUTH_STYLE=token</code> si ton compte utilise{' '}
              <code className="mc-inline-code">Authorization: Token …</code> au lieu de Bearer.
            </div>
          )}

          {kind === 'text' && textProvider === 'pangram' && apiHasPangram === false && (
            <div className="mc-banner mc-banner-warn" role="status">
              <strong>Pangram Labs.</strong> Ajoute <code className="mc-inline-code">PANGRAM_API_KEY</code> dans{' '}
              <code className="mc-inline-code">.env</code> (en-tête <code className="mc-inline-code">x-api-key</code>, endpoint{' '}
              <code className="mc-inline-code">text.api.pangramlabs.com/v3</code>), puis redémarre l’API.
            </div>
          )}

          {kind === 'audio' && audioEntryMode === 'file' && Boolean(file) && apiHasTranscription === false && (
            <div className="mc-banner mc-banner-warn" role="status">
              <strong>Transcription voix.</strong> Ajoute au moins une clé dans <code className="mc-inline-code">.env</code> :{' '}
              <code className="mc-inline-code">GROQ_API_KEY</code> (
              <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">
                Groq — gratuit, recommandé
              </a>
              ), ou <code className="mc-inline-code">HUGGINGFACE_API_TOKEN</code> (
              <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noreferrer">
                Hugging Face
              </a>
              ), ou <code className="mc-inline-code">OPENAI_API_KEY</code>. Voir <code className="mc-inline-code">.env.example</code>.
            </div>
          )}

          <div className="mc-studio">
            <div className="mc-panel">
              <h3>1. Type de média</h3>
              <p className="mc-muted">
                Choisis le <strong>type</strong> de média, puis la <strong>source</strong> (collage brut vs URL, fichier vs URL,
                etc.) : une seule voie à la fois pour que l’analyse corresponde à ce que tu envoies.
              </p>
              <div className="mc-media-tabs" role="tablist" aria-label="Type de média">
                {(Object.keys(KIND_COPY) as MediaKind[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={kind === k}
                    className={`mc-pill${kind === k ? ' is-active' : ''}`}
                    onClick={() => {
                      setKind(k)
                      onFile(null)
                      if (k !== 'text') {
                        setTextInput('')
                        setTextSourceUrl('')
                        setTextEntryMode('paste')
                      }
                      if (k !== 'audio') {
                        setResembleUrl('')
                        setAudioEntryMode('file')
                      }
                      if (k !== 'image' && k !== 'video') {
                        setMediaSourceUrl('')
                        setMediaEntryMode('file')
                      }
                      setResult(null)
                      setError(null)
                      setCompareSeResult(null)
                      setJuryExplainerVisible(false)
                    }}
                  >
                    {KIND_COPY[k].title}
                  </button>
                ))}
              </div>
              <p className="mc-muted mc-kind-hint">{KIND_COPY[kind].hint}</p>
              <InputExplainBlock kind={kind} textProvider={textProvider} />

              {(kind === 'image' || kind === 'video') && (
                <div className="mc-jury-demo-block" style={{ marginTop: 14 }}>
                  <p className="mc-muted" style={{ fontSize: '0.85rem', marginBottom: 8 }}>
                    <strong>Démo jury (~60 s)</strong> — charge un média d’exemple depuis le réseau ; trois lignes rappellent ce
                    que mesure le pipeline (voir aussi la clé des indicateurs à droite).
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      type="button"
                      className="mc-btn mc-btn-ghost"
                      disabled={loading || jurySampleLoading !== false}
                      onClick={async () => {
                        setJuryExplainerVisible(true)
                        setJurySampleLoading('image')
                        setMediaEntryMode('file')
                        setError(null)
                        try {
                          const f = await fetchUrlAsFile(JURY_SAMPLE_IMAGE_URL, 'demo-jury-image.jpg', 'image/jpeg')
                          onFile(f)
                        } catch (e) {
                          setError(e instanceof Error ? e.message : String(e))
                        } finally {
                          setJurySampleLoading(false)
                        }
                      }}
                    >
                      {jurySampleLoading === 'image' ? 'Téléchargement…' : 'Échantillon image'}
                    </button>
                    <button
                      type="button"
                      className="mc-btn mc-btn-ghost"
                      disabled={loading || jurySampleLoading !== false}
                      onClick={async () => {
                        setJuryExplainerVisible(true)
                        setJurySampleLoading('video')
                        setMediaEntryMode('file')
                        setError(null)
                        try {
                          const f = await fetchUrlAsFile(
                            JURY_SAMPLE_VIDEO_URL,
                            'demo-jury-video.webm',
                            'video/webm',
                          )
                          onFile(f)
                        } catch (e) {
                          setError(e instanceof Error ? e.message : String(e))
                        } finally {
                          setJurySampleLoading(false)
                        }
                      }}
                    >
                      {jurySampleLoading === 'video' ? 'Téléchargement…' : 'Échantillon vidéo court'}
                    </button>
                  </div>
                  {juryExplainerVisible ? (
                    <ul className="mc-muted" style={{ fontSize: '0.82rem', marginTop: 10, paddingLeft: 18 }}>
                      {JURY_EXPLAINER_LINES.map((line, i) => (
                        <li key={i} style={{ marginBottom: 6 }}>
                          {line}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              )}

              {kind === 'text' ? (
                <div className="mc-text-wrap">
                  <fieldset className="mc-text-provider-fieldset">
                    <legend className="mc-muted" style={{ fontSize: '0.85rem', marginBottom: 8 }}>
                      Fournisseur d’analyse texte
                    </legend>
                    <div className="mc-media-tabs mc-media-tabs-inline" role="group" aria-label="Fournisseur texte">
                      <button
                        type="button"
                        className={`mc-pill${textProvider === 'winston' ? ' is-active' : ''}`}
                        onClick={() => setTextProvider('winston')}
                      >
                        Winston AI
                      </button>
                      <button
                        type="button"
                        className={`mc-pill${textProvider === 'pangram' ? ' is-active' : ''}`}
                        onClick={() => setTextProvider('pangram')}
                      >
                        Pangram Labs
                      </button>
                    </div>
                  </fieldset>

                  <fieldset className="mc-text-provider-fieldset" style={{ marginTop: 12 }}>
                    <legend className="mc-muted" style={{ fontSize: '0.85rem', marginBottom: 8 }}>
                      Source du texte (une option)
                    </legend>
                    <div className="mc-media-tabs mc-media-tabs-inline" role="tablist" aria-label="Source texte">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={textEntryMode === 'paste'}
                        className={`mc-pill${textEntryMode === 'paste' ? ' is-active' : ''}`}
                        onClick={() => {
                          setTextEntryMode('paste')
                          setTextSourceUrl('')
                        }}
                      >
                        Document / post (collage brut)
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={textEntryMode === 'url'}
                        className={`mc-pill${textEntryMode === 'url' ? ' is-active' : ''}`}
                        onClick={() => setTextEntryMode('url')}
                      >
                        Page web (URL)
                      </button>
                    </div>
                  </fieldset>

                  {textEntryMode === 'paste' ? (
                    <>
                      <textarea
                        className="mc-textarea"
                        value={textInput}
                        onChange={(e) => setTextInput(e.target.value)}
                        placeholder={
                          textProvider === 'pangram'
                            ? 'Colle ici le texte brut : article, post, mail, extrait PDF… (courts textes acceptés).'
                            : `Colle ici le texte brut du document ou post (minimum ${WINSTON_MIN_SEND} caractères ; ${WINSTON_RECOMMENDED}+ recommandé)…`
                        }
                        rows={12}
                        maxLength={150_000}
                        aria-label="Texte brut à analyser"
                      />
                      <p className="mc-text-meta">
                        {textInput.length} caractères
                        {textProvider === 'winston' && textInput.trim().length < WINSTON_MIN_SEND && textInput.length > 0
                          ? ` — minimum ${WINSTON_MIN_SEND} car.`
                          : textProvider === 'pangram' && textInput.trim().length < 1 && textInput.length > 0
                            ? ' — saisir au moins un caractère'
                            : ''}
                        {textProvider === 'winston' &&
                        textInput.trim().length > 0 &&
                        textInput.trim().length < WINSTON_RECOMMENDED
                          ? ` — sous ${WINSTON_RECOMMENDED} car., Winston complète côté serveur si besoin (score moins fiable)`
                          : ''}
                      </p>
                    </>
                  ) : (
                    <>
                      <label className="mc-select-label" style={{ marginTop: 4 }}>
                        <span>URL de la page (article, post — HTTPS)</span>
                        <input
                          type="url"
                          className="mc-input-url"
                          value={textSourceUrl}
                          onChange={(e) => setTextSourceUrl(e.target.value)}
                          placeholder="https://…"
                          inputMode="url"
                          autoComplete="off"
                          aria-label="URL de page HTML à analyser"
                        />
                      </label>
                      <p className="mc-muted" style={{ fontSize: '0.82rem', marginTop: 6, marginBottom: 0 }}>
                        Le serveur télécharge la page, extrait le texte visible (HTML sans exécuter le JavaScript), puis envoie ce
                        texte à {textProvider === 'pangram' ? 'Pangram' : 'Winston'} — même analyse que pour le collage brut.
                      </p>
                    </>
                  )}

                  {textProvider === 'winston' && (
                    <details className="mc-winston-details">
                      <summary>Langues prises en charge et réglage</summary>
                      <div className="mc-winston-details-body">
                        <p className="mc-muted mc-winston-details-lead">
                          L’API Winston analyse le texte dans l’une des langues ci-dessous. Choisis{' '}
                          <strong>détection automatique</strong> pour laisser le modèle inférer la langue, ou force un code si
                          le contenu est mixte ou ambigu.
                        </p>
                        <div className="mc-lang-chips" aria-label="Langues prises en charge par Winston">
                          {WINSTON_LANGUAGE_OPTIONS.filter((o) => o.code !== 'auto').map((o) => (
                            <span key={o.code} className="mc-lang-chip">
                              <span className="mc-lang-chip-code">{o.code}</span>
                              <span className="mc-lang-chip-label">{o.label}</span>
                            </span>
                          ))}
                        </div>
                        <label className="mc-select-label">
                          <span>Langue envoyée à Winston</span>
                          <select
                            className="mc-select"
                            value={textLanguage}
                            onChange={(e) => setTextLanguage(e.target.value)}
                            aria-label="Langue pour l’analyse Winston"
                          >
                            {WINSTON_LANGUAGE_OPTIONS.map((o) => (
                              <option key={o.code} value={o.code}>
                                {o.code === 'auto' ? o.label : `${o.label} (${o.code})`}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </details>
                  )}

                  <div className={`mc-scan-bar${loading ? ' is-visible' : ''}`}>
                    <div />
                  </div>
                </div>
              ) : (
                <>
                  {(kind === 'image' || kind === 'video') && (
                    <fieldset className="mc-text-provider-fieldset" style={{ marginBottom: 14 }}>
                      <legend className="mc-muted" style={{ fontSize: '0.85rem', marginBottom: 8 }}>
                        Source du média (une option)
                      </legend>
                      <div className="mc-media-tabs mc-media-tabs-inline" role="tablist" aria-label="Source image ou vidéo">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mediaEntryMode === 'file'}
                          className={`mc-pill${mediaEntryMode === 'file' ? ' is-active' : ''}`}
                          onClick={() => {
                            setMediaEntryMode('file')
                            setMediaSourceUrl('')
                          }}
                        >
                          Fichier (upload)
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mediaEntryMode === 'url'}
                          className={`mc-pill${mediaEntryMode === 'url' ? ' is-active' : ''}`}
                          onClick={() => {
                            setMediaEntryMode('url')
                            onFile(null)
                          }}
                        >
                          URL du fichier
                        </button>
                      </div>
                    </fieldset>
                  )}

                  {kind === 'audio' && (
                    <fieldset className="mc-text-provider-fieldset" style={{ marginBottom: 14 }}>
                      <legend className="mc-muted" style={{ fontSize: '0.85rem', marginBottom: 8 }}>
                        Source audio (une option)
                      </legend>
                      <div className="mc-media-tabs mc-media-tabs-inline" role="tablist" aria-label="Source audio">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={audioEntryMode === 'file'}
                          className={`mc-pill${audioEntryMode === 'file' ? ' is-active' : ''}`}
                          onClick={() => {
                            setAudioEntryMode('file')
                            setResembleUrl('')
                          }}
                        >
                          Fichier → STT + Winston
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={audioEntryMode === 'resemble_url'}
                          className={`mc-pill${audioEntryMode === 'resemble_url' ? ' is-active' : ''}`}
                          onClick={() => {
                            setAudioEntryMode('resemble_url')
                            onFile(null)
                          }}
                        >
                          URL → Resemble
                        </button>
                      </div>
                    </fieldset>
                  )}

                  {(((kind === 'image' || kind === 'video') && mediaEntryMode === 'file') ||
                    (kind === 'audio' && audioEntryMode === 'file')) && (
                    <div
                      className={`mc-drop${loading ? ' is-busy' : ''}${dragOver ? ' is-drag' : ''}`}
                      onDragOver={(e) => {
                        e.preventDefault()
                        setDragOver(true)
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault()
                        setDragOver(false)
                        const f = e.dataTransfer.files[0]
                        if (f) {
                          if (kind === 'image' || kind === 'video') setMediaEntryMode('file')
                          if (kind === 'audio') setAudioEntryMode('file')
                          onFile(f)
                        }
                      }}
                    >
                      <p>{file ? file.name : 'Glissez-déposez un fichier'}</p>
                      <span>{file ? `${(file.size / 1024 / 1024).toFixed(2)} Mo` : 'ou choisissez depuis votre appareil'}</span>
                      <label className="mc-file-label">
                        <input
                          type="file"
                          accept={KIND_COPY[kind].accept}
                          className="mc-file-input"
                          onChange={(e) => {
                            const f = e.target.files?.[0] ?? null
                            if (f) {
                              if (kind === 'image' || kind === 'video') setMediaEntryMode('file')
                              if (kind === 'audio') setAudioEntryMode('file')
                            }
                            onFile(f)
                          }}
                        />
                        <span className="mc-btn mc-btn-ghost">Parcourir</span>
                      </label>
                      <div className={`mc-scan-bar${loading ? ' is-visible' : ''}`}>
                        <div />
                      </div>
                    </div>
                  )}

                  {(kind === 'image' || kind === 'video') && mediaEntryMode === 'url' && (
                    <div style={{ marginTop: 4 }}>
                      <label className="mc-select-label">
                        <span>URL directe du fichier ({kind === 'video' ? 'vidéo' : 'image'}, HTTPS public)</span>
                        <input
                          type="url"
                          className="mc-input-url"
                          value={mediaSourceUrl}
                          onChange={(e) => setMediaSourceUrl(e.target.value)}
                          placeholder={
                            kind === 'video'
                              ? 'https://…/fichier.mp4 — le serveur télécharge puis extrait une frame'
                              : 'https://…/photo.jpg — le serveur télécharge puis envoie à Sightengine'
                          }
                          inputMode="url"
                          autoComplete="off"
                          aria-label="URL du média image ou vidéo"
                        />
                      </label>
                      <p className="mc-muted" style={{ fontSize: '0.82rem', marginTop: 6 }}>
                        L’URL doit renvoyer un Content-Type {kind === 'video' ? 'vidéo' : 'image'} lisible (fichier public).
                      </p>
                    </div>
                  )}

                  {kind === 'audio' && audioEntryMode === 'resemble_url' && (
                    <div className="mc-audio-options">
                      <label className="mc-select-label">
                        <span>URL HTTPS publique du média audio (Resemble)</span>
                        <input
                          type="url"
                          className="mc-input-url"
                          value={resembleUrl}
                          onChange={(e) => setResembleUrl(e.target.value)}
                          placeholder="https://…/audio.mp3"
                          inputMode="url"
                          autoComplete="off"
                          aria-label="URL du média pour Resemble"
                        />
                      </label>
                      <p className="mc-muted mc-audio-options-hint">
                        Resemble télécharge ce fichier depuis Internet (HTTPS public). Pas de transcription Winston dans ce mode
                        — uniquement la détection deepfake / synthèse Resemble.
                      </p>
                    </div>
                  )}

                  {kind === 'audio' && audioEntryMode === 'file' && (
                    <div className="mc-audio-options">
                      <label className="mc-select-label">
                        <span>Langue (transcription + Winston)</span>
                        <select
                          className="mc-select"
                          value={textLanguage}
                          onChange={(e) => setTextLanguage(e.target.value)}
                          aria-label="Langue pour transcription et analyse"
                        >
                          {WINSTON_LANGUAGE_OPTIONS.map((o) => (
                            <option key={o.code} value={o.code}>
                              {o.code === 'auto' ? o.label : `${o.label} (${o.code})`}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p className="mc-muted mc-audio-options-hint">
                        Fichiers : mp3, wav, m4a, webm… — limite ~25&nbsp;Mo (Groq / OpenAI). Hugging Face : quotas selon le
                        compte.
                      </p>
                    </div>
                  )}
                </>
              )}

              <button
                type="button"
                className="mc-btn mc-btn-primary"
                onClick={analyze}
                disabled={
                  loading ||
                  (kind === 'text'
                    ? textEntryMode === 'url'
                      ? !textSourceUrl.trim()
                      : textInput.trim().length < (textProvider === 'pangram' ? PANGRAM_MIN_SEND : WINSTON_MIN_SEND)
                    : kind === 'audio'
                      ? audioEntryMode === 'resemble_url'
                        ? !resembleUrl.trim()
                        : !file
                      : mediaEntryMode === 'url'
                        ? !mediaSourceUrl.trim()
                        : !file)
                }
              >
                {loading
                  ? 'Analyse en cours…'
                  : kind === 'text'
                    ? textProvider === 'pangram'
                      ? 'Analyser le texte (Pangram Labs)'
                      : 'Analyser le texte (Winston AI)'
                    : kind === 'audio'
                      ? audioEntryMode === 'resemble_url'
                        ? 'Analyser avec Resemble (URL)'
                        : 'Transcrire la voix puis analyser (STT + Winston)'
                      : 'Envoyer à Sightengine'}
              </button>
              {kind !== 'text' &&
                file &&
                !loading &&
                ((kind === 'image' || kind === 'video') ? mediaEntryMode === 'file' : audioEntryMode === 'file') && (
                  <button type="button" className="mc-btn mc-btn-ghost mc-btn-inline" onClick={() => onFile(null)}>
                    Effacer le fichier
                  </button>
                )}
              {kind === 'audio' && audioEntryMode === 'resemble_url' && !loading && resembleUrl.trim().length > 0 && (
                <button type="button" className="mc-btn mc-btn-ghost mc-btn-inline" onClick={() => setResembleUrl('')}>
                  Effacer l’URL Resemble
                </button>
              )}
              {kind === 'text' && textEntryMode === 'paste' && !loading && textInput.length > 0 && (
                <button type="button" className="mc-btn mc-btn-ghost mc-btn-inline" onClick={() => setTextInput('')}>
                  Effacer le texte
                </button>
              )}
              {kind === 'text' && textEntryMode === 'url' && !loading && textSourceUrl.trim().length > 0 && (
                <button type="button" className="mc-btn mc-btn-ghost mc-btn-inline" onClick={() => setTextSourceUrl('')}>
                  Effacer l’URL
                </button>
              )}
              {(kind === 'image' || kind === 'video') &&
                mediaEntryMode === 'url' &&
                !loading &&
                mediaSourceUrl.trim().length > 0 && (
                  <button type="button" className="mc-btn mc-btn-ghost mc-btn-inline" onClick={() => setMediaSourceUrl('')}>
                    Effacer l’URL média
                  </button>
                )}
            </div>

            <div className="mc-panel">
              <h3>2. Résultat</h3>
              <p className="mc-muted">
                Statut explicite, parcours de traitement et « pourquoi » — plus scores et JSON brut.
              </p>

              <div className="mc-banner mc-banner-warn mc-part1-limits" role="note" style={{ fontSize: '0.82rem' }}>
                <strong>Limites :</strong> nous ne capturons pas le sens contextuel complet ni les intentions — seulement des
                scores techniques renvoyés par les API (à interpréter, pas à opposer comme preuve unique).
              </div>

              {explainSnapshot ? <ExplainableStatusCard snapshot={explainSnapshot} /> : null}

              {part1FetchedTextUrl ? (
                <div className="mc-banner mc-banner-info" role="status" style={{ marginTop: 12, fontSize: '0.88rem' }}>
                  <strong>Source page web :</strong>{' '}
                  <a href={part1FetchedTextUrl} target="_blank" rel="noreferrer noopener">
                    {part1FetchedTextUrl.length > 72 ? `${part1FetchedTextUrl.slice(0, 72)}…` : part1FetchedTextUrl}
                  </a>
                  <span className="mc-muted"> — texte extrait côté serveur (HTML statique), puis même API qu’après collage.</span>
                </div>
              ) : null}

              {part1FetchedMediaUrl ? (
                <div className="mc-banner mc-banner-info" role="status" style={{ marginTop: 12, fontSize: '0.88rem' }}>
                  <strong>Média via URL :</strong>{' '}
                  <a href={part1FetchedMediaUrl} target="_blank" rel="noreferrer noopener">
                    {part1FetchedMediaUrl.length > 72 ? `${part1FetchedMediaUrl.slice(0, 72)}…` : part1FetchedMediaUrl}
                  </a>
                  <span className="mc-muted"> — fichier téléchargé sur le serveur Verifyk, puis même pipeline Sightengine.</span>
                </div>
              ) : null}

              {whyLine ? (
                <div
                  className="mc-banner mc-banner-info"
                  role="region"
                  aria-label="Synthèse pourquoi ce score"
                  style={{ marginTop: 12 }}
                >
                  <strong>Pourquoi ce score ?</strong> {whyLine}
                </div>
              ) : null}

              <details className="mc-winston-details mc-winston-details-legend">
                <summary>Clé des indicateurs (pourquoi ces métriques ?)</summary>
                <div className="mc-winston-details-body">
                  <div className="mc-legend">
                    {resultPanelLegend.map((item) => (
                        <div key={item.title} className="mc-legend-item">
                          <strong>{item.title}</strong>
                          <p>{item.body}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </details>

              {showLegacyErrorBanner && error != null && error !== '' && (
                <div className="mc-banner mc-banner-error" role="alert">
                  {explainApiError(formatUserFacingError(error))}
                </div>
              )}

              {result != null &&
                typeof result === 'object' &&
                typeof (result as { menacraft_note?: string }).menacraft_note === 'string' && (
                  <div className="mc-banner mc-banner-info" role="status">
                    {(result as { menacraft_note: string }).menacraft_note}
                  </div>
                )}

              {result != null &&
                typeof result === 'object' &&
                Boolean((result as { menacraft_winston_text_padded?: boolean }).menacraft_winston_text_padded) && (
                  <div className="mc-banner mc-banner-warn" role="status">
                    Texte complété côté serveur (longueur minimale Winston / marge de comptage API). Le score reste indicatif.
                  </div>
                )}

              {!result && !loading && !error && (
                <div className="mc-placeholder-hint">Les scores et la réponse API apparaîtront ici après l’envoi.</div>
              )}

              {loading && (
                <div className="mc-placeholder-hint">
                  {kind === 'text'
                    ? textEntryMode === 'url'
                      ? 'Téléchargement de la page, extraction du texte, puis analyse…'
                      : textProvider === 'pangram'
                        ? 'Envoi du texte à Pangram Labs (text.api.pangramlabs.com)…'
                        : 'Envoi du texte à Winston AI (api.gowinston.ai)…'
                    : kind === 'audio'
                      ? audioEntryMode === 'resemble_url'
                        ? 'Envoi de l’URL à Resemble AI (app.resemble.ai)…'
                        : 'Transcription (Groq / Hugging Face / OpenAI), puis analyse Winston…'
                      : kind === 'video'
                        ? mediaEntryMode === 'url'
                          ? 'Téléchargement de la vidéo, extraction d’une frame (ffmpeg), puis Sightengine…'
                          : 'Extraction d’une image depuis la vidéo (ffmpeg), puis envoi à Sightengine…'
                        : mediaEntryMode === 'url'
                          ? 'Téléchargement de l’image depuis l’URL, puis envoi à Sightengine…'
                          : 'Connexion à Sightengine via l’API Verifyk…'}
                </div>
              )}

              {showPangram && pangram && <PangramResultBlock p={pangram} />}

              {showPangramWindows ? <PangramWindowsPanel rows={pangramWindows} /> : null}

              {showResemble && isResembleResult(result) ? <ResembleDetectReport data={result} /> : null}

              {showWinston && winston && (
                <>
                  {audioTranscript ? (
                    <div className="mc-transcript-card" role="region" aria-label="Transcription audio">
                      <strong className="mc-transcript-title">
                        Transcription{transcriptionProviderLabel ? ` (${transcriptionProviderLabel})` : ''}
                      </strong>
                      <p className="mc-transcript-body">{audioTranscript}</p>
                    </div>
                  ) : null}
                  <WinstonResultBlock w={winston} />
                </>
              )}

              {showScores && (
                <>
                  <div className="mc-score-grid">
                    {summary!.rows.map((row) => (
                      <ScoreCard key={row.key} row={row} />
                    ))}
                  </div>
                  <p className="mc-score-footnote">
                    Probabilités renvoyées par Sightengine (0–100 %). Plus la valeur est élevée, plus le modèle est confiant
                    pour ce signal.
                  </p>
                </>
              )}

              {showSightenginePanel && summary ? <SightengineResultPanel data={result} summary={summary} /> : null}

              {showSightenginePanel && file && kind !== 'text' && kind !== 'audio' ? (
                <div style={{ marginTop: 14 }}>
                  <p className="mc-muted" style={{ fontSize: '0.82rem', marginBottom: 8 }}>
                    <strong>Même fichier, autre jeu de modèles</strong> : relancer Sightengine avec{' '}
                    <code className="mc-inline-code">genai</code> seul (sans{' '}
                    <code className="mc-inline-code">deepfake</code>) pour montrer que l’outil{' '}
                    <em>interprète</em> les signaux — pas seulement un blocage binaire.
                  </p>
                  <button
                    type="button"
                    className="mc-btn mc-btn-ghost"
                    onClick={runCompareSightengine}
                    disabled={loading || compareSeLoading}
                  >
                    {compareSeLoading ? 'Comparaison en cours…' : 'Comparer (genai seul, sans deepfake)'}
                  </button>
                </div>
              ) : null}

              {showCompareBlock && compareSummary ? (
                <div className="mc-compare-sightengine" style={{ marginTop: 16 }} role="region" aria-label="Comparaison Sightengine">
                  <h4 className="mc-pangram-windows-title" style={{ marginBottom: 8 }}>
                    Comparaison avant / après filtre modèles
                  </h4>
                  <p className="mc-muted" style={{ fontSize: '0.82rem', marginBottom: 12 }}>
                    Gauche :{' '}
                    <code className="mc-inline-code">{sightModelsMain ?? 'genai,deepfake'}</code> · Droite :{' '}
                    <code className="mc-inline-code">{sightModelsCompare ?? 'genai'}</code>
                  </p>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 12,
                      alignItems: 'start',
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: '0.85rem' }}>Analyse principale</strong>
                      <div className="mc-score-grid" style={{ marginTop: 8 }}>
                        {summary!.rows.map((row) => (
                          <ScoreCard key={`m-${row.key}`} row={row} />
                        ))}
                      </div>
                    </div>
                    <div>
                      <strong style={{ fontSize: '0.85rem' }}>Sans modèle deepfake</strong>
                      <div className="mc-score-grid" style={{ marginTop: 8 }}>
                        {compareSummary.rows.map((row) => (
                          <ScoreCard key={`c-${row.key}`} row={row} />
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {result != null && !loading && !error ? (
                <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="mc-btn mc-btn-ghost"
                    onClick={() =>
                      openPart1AuthenticityReport({
                        kind,
                        fileName: file?.name ?? null,
                        whyLine,
                        resultJson: result,
                        compareJson: compareSeResult,
                        modelsMain: sightModelsMain,
                        modelsCompare: sightModelsCompare,
                      })
                    }
                  >
                    Rapport authenticité média (impression / PDF)
                  </button>
                </div>
              ) : null}

              {result != null &&
              summary?.requestId &&
              !isWinstonResult(result) &&
              !isPangramResult(result) &&
              !isResembleResult(result) &&
              !showSightenginePanel ? (
                <p className="mc-req-id">
                  Requête : <code className="mc-inline-code">{summary.requestId}</code>
                </p>
              ) : null}

              {result != null ? (
                <details className="mc-json-details">
                  <summary>Réponse JSON complète</summary>
                  <pre className="mc-json">{JSON.stringify(result, null, 2)}</pre>
                </details>
              ) : null}
            </div>
          </div>
        </section>

        <TrustLensSection />

        <SourceCredibilitySection />

        <UnifiedPostSection />

        <section id="suite" className="mc-section" aria-labelledby="suite-title">
          <div className="mc-section-head">
            <h2 id="suite-title">Prochaines étapes produit</h2>
            <p>
              Verifyk : file d’attente vidéo, rappels asynchrones, et raffinement du score global — la{' '}
              <a href="#partie4-detection-unifiee">synthèse partie 4</a> pose déjà la base multi-signaux sur une URL.
            </p>
          </div>
        </section>

        <section className="vk-cta" aria-labelledby="vk-cta-title">
          <h2 id="vk-cta-title">
            Arrêtez d’assumer.
            <br />
            Commencez à <em>vérifier.</em>
          </h2>
          <p>Journalistes, équipes produit, curieux : une même interface pour croiser médias, contexte et source.</p>
          <button
            type="button"
            className="vk-btn-cut vk-btn-cut-primary"
            style={{ fontSize: '0.82rem', padding: '17px 40px' }}
            onClick={() => document.getElementById('etape1')?.scrollIntoView({ behavior: 'smooth' })}
          >
            Ouvrir le studio
          </button>
        </section>

        <footer className="vk-footer">
          <p className="vk-footer-copy">© {new Date().getFullYear()} Verifyk — la vérité technique se construit par étapes.</p>
          <div className="vk-footer-links">
            <a href="#etape1">Médias</a>
            <a href="#partie2-trustlens">Contexte</a>
            <a href="#partie3-source-credibility">Source</a>
            <a href="#partie4-detection-unifiee">Synthèse IA</a>
            <a href="#vision">Produit</a>
          </div>
        </footer>
      </div>
    </div>
  )
}
