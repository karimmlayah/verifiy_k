import type { ExplainableSnapshot } from './explainableLogic'
import { INPUT_EXPLAIN_COPY, type MediaKindExplain, type TextProviderExplain } from './explainableLogic'

export function ExplainableStatusCard({ snapshot }: { snapshot: ExplainableSnapshot }) {
  const toneClass =
    snapshot.tone === 'ok'
      ? 'mc-explain-status--ok'
      : snapshot.tone === 'mid'
        ? 'mc-explain-status--mid'
        : snapshot.tone === 'caution'
          ? 'mc-explain-status--caution'
          : snapshot.tone === 'alert'
            ? 'mc-explain-status--alert'
            : 'mc-explain-status--error'

  return (
    <div className={`mc-explain-status ${toneClass}`} role="status" aria-live="polite">
      <div className="mc-explain-status-head">
        <span className="mc-explain-status-dot" aria-hidden />
        <div>
          <h4 className="mc-explain-status-title">{snapshot.title}</h4>
          {snapshot.subtitle ? <p className="mc-explain-status-sub">{snapshot.subtitle}</p> : null}
        </div>
      </div>
      {snapshot.pipeline && snapshot.pipeline.length > 0 ? (
        <div className="mc-explain-pipeline">
          <strong className="mc-explain-pipeline-label">Parcours de traitement</strong>
          <ol className="mc-explain-pipeline-list">
            {snapshot.pipeline.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </div>
      ) : null}
      <div className="mc-explain-why">
        <strong className="mc-explain-why-label">Pourquoi ce résultat ?</strong>
        <ul className="mc-explain-why-list">
          {snapshot.why.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}

export function InputExplainBlock({
  kind,
  textProvider,
}: {
  kind: MediaKindExplain
  textProvider: TextProviderExplain
}) {
  const base = INPUT_EXPLAIN_COPY[kind]
  const bullets =
    kind === 'text'
      ? textProvider === 'pangram'
        ? [
            'Posts, articles ou texte extrait d’un document : colle le contenu (pas de PDF natif à l’étape 1).',
            'Pangram renvoie des scores globaux ; si l’API envoie des « windows », l’UI liste les passages les plus marqués.',
            'Ouvre « Clé des indicateurs » pour le vocabulaire Pangram.',
          ]
        : [
            'Même usage pour documents / posts : colle le texte à analyser.',
            'Winston : langue auto ou forcée ; score humain sur le bloc ; lisibilité = fluidité estimée.',
            'Ouvre « Clé des indicateurs » pour le détail Winston.',
          ]
      : base.bullets

  return (
    <details className="mc-explain-input">
      <summary>{base.title}</summary>
      <ul className="mc-explain-input-list">
        {bullets.map((b, i) => (
          <li key={i}>{b}</li>
        ))}
      </ul>
    </details>
  )
}
