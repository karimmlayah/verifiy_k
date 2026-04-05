import type { PangramSummary } from './pangramSummary'
import { isPangramResult } from './pangramSummary'
import { isResembleResult, summarizeResemble } from './resembleSummary'
import { explainSightengineRow, type ScoreRow, summarizeSightengine } from './sightengineSummary'
import { winstonLanguageLabel } from './winstonMeta'
import { isWinstonResult, summarizeWinston } from './winstonSummary'

export type MediaKindExplain = 'image' | 'video' | 'audio' | 'text'
export type TextProviderExplain = 'winston' | 'pangram'

export type ExplainTone = 'ok' | 'mid' | 'caution' | 'alert' | 'error'

export type ExplainableSnapshot = {
  tone: ExplainTone
  title: string
  subtitle?: string
  why: string[]
  pipeline?: string[]
}

function splitErrorLines(msg: string): string[] {
  return msg
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

type WinstonSum = NonNullable<ReturnType<typeof summarizeWinston>>

function sightengineToneFromRows(rows: ScoreRow[]): ExplainTone {
  if (!rows.length) return 'mid'
  const max = Math.max(...rows.map((r) => r.percent))
  if (max >= 72) return 'alert'
  if (max >= 38) return 'caution'
  return 'ok'
}

function sightengineTitleFromRows(rows: ScoreRow[]): string {
  if (!rows.length) return 'Analyse Sightengine'
  const max = Math.max(...rows.map((r) => r.percent))
  if (max >= 72) return 'Signaux forts (IA / deepfake)'
  if (max >= 38) return 'Signaux modérés — à interpréter avec prudence'
  return 'Peu d’indices côté Sightengine'
}

/**
 * Synthèse « IA explicable » : statut lisible + pourquoi, pour tous les modes (image, vidéo, audio, texte).
 */
export function buildExplainableSnapshot(
  kind: MediaKindExplain,
  _textProvider: TextProviderExplain,
  result: unknown,
  error: string | null,
  summary: ReturnType<typeof summarizeSightengine> | null,
  winston: WinstonSum | null,
  pangram: PangramSummary | null,
  winstonPadded: boolean,
): ExplainableSnapshot | null {
  const errLines = error ? splitErrorLines(error) : []

  if (!result && error) {
    return {
      tone: 'error',
      title: 'Analyse non disponible',
      subtitle: 'La requête n’a pas abouti ou le serveur n’a pas renvoyé de résultat.',
      why: errLines,
    }
  }

  if (result && typeof result === 'object') {
    const o = result as Record<string, unknown>

    if (isResembleResult(result)) {
      const rs = summarizeResemble(result)
      const pipeline = [
        'Le serveur Verifyk appelle POST https://app.resemble.ai/api/v2/detect avec l’URL que tu as fournie (JSON, pas l’upload direct du fichier).',
        'Resemble télécharge le média depuis cette URL ; elle doit être en HTTPS et publiquement joignable.',
      ]
      if (!rs) {
        return {
          tone: 'mid',
          title: 'Réponse Resemble',
          subtitle: 'Structure inattendue — voir le JSON brut.',
          why: ['Le corps ne contient pas les champs item attendus.'],
          pipeline,
        }
      }
      const label = (rs.label || '').toLowerCase()
      const tone: ExplainTone =
        label.includes('fake') ? 'alert' : label.includes('real') ? 'ok' : 'mid'
      const why: string[] = []
      if (rs.uuid) why.push(`Identifiant du job / résultat : ${rs.uuid}.`)
      if (rs.status) why.push(`Statut renvoyé par Resemble : ${rs.status}.`)
      if (rs.mediaType) why.push(`Type de média analysé : ${rs.mediaType}.`)
      if (rs.label) why.push(`Label principal (metrics) : ${rs.label}.`)
      if (rs.aggregatedScore != null) why.push(`Score agrégé : ${rs.aggregatedScore} (format texte renvoyé par l’API).`)
      if (rs.consistency) why.push(`Cohérence (consistency) : ${rs.consistency}.`)
      if (rs.intelligenceSnippet) why.push(`Analyse « intelligence » (extrait) : ${rs.intelligenceSnippet}`)
      if (rs.success === false) why.push('Le champ success est à false : consulter le message d’erreur Resemble dans le JSON.')
      if (!why.length) why.push('Voir les champs item.metrics et item.status dans la réponse JSON.')
      const title =
        label.includes('fake') ? 'Resemble : signal deepfake / synthétique' : label.includes('real') ? 'Resemble : signal plutôt authentique' : 'Resemble — détection terminée'
      if (error) why.unshift(...splitErrorLines(error).map((l) => `Attention — ${l}`))
      return { tone, title, subtitle: 'Deepfake detection (Resemble AI)', why, pipeline }
    }

    if (isWinstonResult(result) && winston) {
      const v =
        winston.humanScore >= 65 ? 'ok' : winston.humanScore >= 40 ? ('mid' as const) : ('alert' as const)
      const toneMap = { ok: 'ok' as const, mid: 'mid' as const, alert: 'alert' as const }
      const title =
        winston.humanScore >= 65
          ? 'Texte classé plutôt humain (Winston)'
          : winston.humanScore >= 40
            ? 'Texte en zone indécise (Winston)'
            : 'Texte classé plutôt IA / assisté (Winston)'
      const lang = winston.language ? winstonLanguageLabel(winston.language) ?? winston.language : null
      const why: string[] = [
        `Score « humain » ${winston.humanScore} % : Winston estime cette probabilité sur le passage analysé (outil statistique, pas une preuve).`,
        `Lecture inverse : probabilité de contenu IA affichée ~ ${winston.aiEstimate} %.`,
      ]
      if (winston.readability != null) {
        why.push(`Lisibilité ${winston.readability}/100 : indice de fluidité du texte côté Winston.`)
      }
      if (lang) why.push(`Langue prise en compte : ${lang}.`)
      if (winstonPadded) {
        why.push(
          'Le texte envoyé à Winston a été complété côté serveur (longueur minimale API) : le score est plus indicatif que sur un long texte seul.',
        )
      }
      const pipeline =
        kind === 'audio'
          ? [
              'Étape 1 : transcription automatique (speech-to-text) du fichier audio.',
              'Étape 2 : analyse Winston sur le transcript — le résultat reflète le texte entendu, pas la voix brute.',
            ]
          : kind === 'text' && typeof o.menacraft_source_url === 'string' && o.menacraft_source_url.trim()
            ? [
                'Le serveur Verifyk a téléchargé la page à l’URL fournie et en a extrait le texte visible (HTML simplifié — pas d’exécution JavaScript côté site).',
                'Winston analyse ce texte extrait de la même façon que si tu l’avais collé dans la zone « Texte ».',
              ]
            : undefined
      if (error) why.unshift(...errLines.map((l) => `Attention — ${l}`))
      return { tone: toneMap[v], title, subtitle: kind === 'audio' ? 'Voix → transcript → Winston' : undefined, why, pipeline }
    }

    if (isWinstonResult(result) && !winston) {
      const desc =
        typeof o.description === 'string'
          ? o.description
          : typeof o.error === 'string'
            ? o.error
            : 'Réponse Winston incomplète ou refusée.'
      return {
        tone: 'error',
        title: 'Analyse texte non aboutie (Winston)',
        subtitle: typeof o.error === 'string' ? o.error : undefined,
        why: [desc, ...errLines].filter(Boolean),
      }
    }

    if (isPangramResult(result)) {
      if (!pangram) return null
      const apiErr = typeof o.error === 'string' ? o.error : ''
      if (apiErr && !pangram.predictionShort && pangram.fractionHuman == null) {
        return {
          tone: 'error',
          title: 'Analyse Pangram non disponible',
          why: [apiErr, ...errLines].filter(Boolean),
        }
      }
      if (pangram && !error) {
        const pv =
          pangram.fractionHuman != null && pangram.fractionHuman >= 0.55
            ? ('ok' as const)
            : pangram.fractionAi != null && pangram.fractionAi >= 0.55
              ? ('alert' as const)
              : ('mid' as const)
        const title =
          pangram.headline ||
          pangram.predictionShort ||
          (pv === 'ok' ? 'Pangram : plutôt humain' : pv === 'alert' ? 'Pangram : signal IA' : 'Pangram : résultat mixte ou indécis')
        const why: string[] = []
        if (pangram.predictionShort) why.push(`Classification courte : « ${pangram.predictionShort} ».`)
        if (pangram.fractionHuman != null) {
          why.push(
            `fraction_human ≈ ${Math.round(pangram.fractionHuman * 100)} % du texte attribué à une rédaction humaine par le modèle Pangram.`,
          )
        }
        if (pangram.fractionAi != null) {
          why.push(`fraction_ai ≈ ${Math.round(pangram.fractionAi * 100)} % attribué à du contenu généré par IA.`)
        }
        if (pangram.fractionAiAssisted != null) {
          why.push(`fraction_ai_assisted ≈ ${Math.round(pangram.fractionAiAssisted * 100)} % pour du texte assisté par IA.`)
        }
        if (pangram.prediction) {
          why.push(pangram.prediction.length > 400 ? `${pangram.prediction.slice(0, 400)}…` : pangram.prediction)
        }
        if (!why.length) why.push('Réponse Pangram reçue — détail dans le JSON et les cartes ci-dessous.')
        const toneMap = { ok: 'ok' as const, mid: 'mid' as const, alert: 'alert' as const }
        const pipeline =
          kind === 'text' && typeof o.menacraft_source_url === 'string' && o.menacraft_source_url.trim()
            ? [
                'Le serveur Verifyk a téléchargé la page à l’URL fournie et en a extrait le texte visible (HTML simplifié).',
                'Pangram analyse ce texte extrait comme un collage manuel dans le studio.',
              ]
            : undefined
        return { tone: toneMap[pv], title, subtitle: 'Pangram Labs — détection sur texte', why, pipeline }
      }
    }

    if ((kind === 'image' || kind === 'video') && summary) {
      if (!summary.ok) {
        return {
          tone: 'error',
          title: 'Sightengine n’a pas analysé le média',
          why: [summary.errorMessage || 'Erreur inconnue', ...errLines].filter(Boolean),
        }
      }
      if (summary.rows.length > 0) {
        const tone = sightengineToneFromRows(summary.rows)
        const title = sightengineTitleFromRows(summary.rows)
        const why = summary.rows.map((row) => explainSightengineRow(row))
        if (summary.insights) {
          why.push(summary.insights.bandSummary)
          why.push(summary.insights.dominantLine)
          if (summary.insights.spreadLine) why.push(summary.insights.spreadLine)
        }
        const fetchedMedia =
          typeof o.menacraft_fetched_media_url === 'string' && o.menacraft_fetched_media_url.trim()
        const pipelineBase =
          kind === 'video'
            ? [
                'Une frame JPEG est extraite de la vidéo (vers ~1 s, ou le début si besoin).',
                'Cette image est envoyée à Sightengine avec les mêmes modèles que pour une photo (genai + deepfake).',
              ]
            : ['L’image est envoyée à Sightengine (modèles genai + deepfake sur le fichier fourni).']
        const pipeline = fetchedMedia
          ? [
              'Le serveur Verifyk télécharge le média depuis l’URL indiquée (champ media_url), puis applique le même pipeline que pour un fichier joint.',
              ...pipelineBase,
            ]
          : pipelineBase
        if (error) why.unshift(...errLines.map((l) => `Attention — ${l}`))
        return { tone, title, subtitle: kind === 'video' ? 'Image extraite puis analyse « photo »' : undefined, why, pipeline }
      }
      if (summary.ok) {
        return {
          tone: 'mid',
          title: 'Réponse Sightengine sans scores attendus',
          why: [
            'Le statut est « succès » mais aucune probabilité genai/deepfake n’a été trouvée dans le JSON. Ouvre la réponse brute pour inspecter les champs.',
          ],
          pipeline:
            kind === 'video'
              ? [
                  'Une frame a été extraite de la vidéo puis envoyée à Sightengine.',
                  'Si tu attends des scores, vérifie le plan API Sightengine et le corps de réponse.',
                ]
              : ['L’image a été envoyée à Sightengine — contrôle le JSON pour le détail.'],
        }
      }
    }
  }

  if (error && result) {
    return {
      tone: 'error',
      title: 'Erreur signalée malgré une réponse partielle',
      why: errLines.length ? errLines : ['Voir le message d’erreur et le JSON brut pour le détail.'],
    }
  }

  return null
}

export const INPUT_EXPLAIN_COPY: Record<MediaKindExplain, { title: string; bullets: string[] }> = {
  image: {
    title: 'Image — que va-t-on analyser ?',
    bullets: [
      'Le fichier est envoyé à Sightengine (modèles genai + deepfake).',
      'Tu peux aussi coller une **URL HTTPS** d’image publique : le serveur télécharge le fichier puis applique le même appel Sightengine.',
      'Les pourcentages indiquent la confiance du modèle sur chaque signal, pas une condamnation.',
      'Le bandeau « Statut » résume le niveau global ; la liste « Pourquoi » détaille chaque score.',
    ],
  },
  video: {
    title: 'Vidéo — que va-t-on analyser ?',
    bullets: [
      'Une seule image est extraite de la vidéo (frame), puis traitée comme une photo par Sightengine.',
      'Tu peux fournir une **URL HTTPS** de vidéo publique : téléchargement côté serveur, puis extraction de frame comme pour un upload.',
      'Les scores ne portent pas sur tout le film : changer de plan peut changer le résultat.',
      'Le statut et le parcours de traitement le rappellent explicitement après l’analyse.',
    ],
  },
  audio: {
    title: 'Voix — que va-t-on analyser ?',
    bullets: [
      'Avec **fichier** : transcription (Groq, Hugging Face ou OpenAI) puis Winston sur le texte (pas l’audio brut).',
      'Avec **URL Resemble** : détection deepfake côté Resemble — l’URL doit être en **HTTPS public** (Resemble télécharge le fichier).',
      'Tu peux remplir l’URL seule (sans fichier) ou n’envoyer que le fichier : les deux flux sont distincts.',
    ],
  },
  text: {
    title: 'Texte — que va-t-on analyser ?',
    bullets: [
      'Articles, posts réseaux, e-mails ou texte extrait d’un PDF/DOC : colle le contenu ici (pas d’upload de fichier binaire à l’étape 1).',
      'Ou indique une **URL HTTPS** d’une page HTML : le serveur extrait le texte visible (sans exécuter le JS du site), puis Winston ou Pangram comme pour un collage.',
      'Winston : score « humain » 0–100 et lisibilité ; complément automatique si le texte est trop court pour l’API.',
      'Pangram : fractions + libellés ; si l’API renvoie des « windows », une liste met en évidence les passages les plus suspects.',
    ],
  },
}
