/** Codes acceptés par l’API Winston v2 `language` (doc gowinston.ai). */
export const WINSTON_LANGUAGE_OPTIONS: { code: string; label: string }[] = [
  { code: 'auto', label: 'Détection automatique' },
  { code: 'en', label: 'Anglais' },
  { code: 'fr', label: 'Français' },
  { code: 'es', label: 'Espagnol' },
  { code: 'pt', label: 'Portugais' },
  { code: 'nl', label: 'Néerlandais' },
  { code: 'de', label: 'Allemand' },
  { code: 'pl', label: 'Polonais' },
  { code: 'it', label: 'Italien' },
  { code: 'ro', label: 'Roumain' },
  { code: 'id', label: 'Indonésien' },
  { code: 'tl', label: 'Tagalog' },
  { code: 'ru', label: 'Russe' },
  { code: 'bg', label: 'Bulgare' },
  { code: 'zh', label: 'Chinois (simplifié)' },
]

export function winstonLanguageLabel(code: string | null | undefined): string | null {
  if (!code || typeof code !== 'string') return null
  const row = WINSTON_LANGUAGE_OPTIONS.find((o) => o.code === code)
  return row ? `${row.label} (${code})` : code
}

/** Légende : à quoi correspond chaque élément affiché après analyse. */
export const WINSTON_RESULT_LEGEND: { title: string; body: string }[] = [
  {
    title: 'Score humain (anneau %)',
    body:
      'Estimation Winston (0–100) : plus la valeur est élevée, plus le modèle juge le texte rédigé par un humain. Ce n’est pas une preuve, seulement un signal statistique.',
  },
  {
    title: 'Probabilité IA (~100 − score humain)',
    body:
      'Lecture rapide du complément : plus elle est élevée, plus le modèle penche vers une rédaction assistée par IA. À interpréter avec prudence sur les courts textes.',
  },
  {
    title: 'Pastille (Plutôt humain · Indécis · Plutôt IA)',
    body:
      'Repères Verifyk pour classer le score : à partir de 65 plutôt humain, entre 40 et 64 zone grise, sous 40 plutôt IA. Utile pour parcourir beaucoup de résultats, pas pour trancher seul.',
  },
  {
    title: 'Lisibilité',
    body:
      'Indice Winston sur la facilité de lecture du passage, dans la langue prise en compte pour l’analyse.',
  },
  {
    title: 'Langue détectée ou choisie',
    body:
      'Code renvoyé par l’API (ex. fr, en). Avec « Détection automatique », Winston infère la langue parmi celles listées ci-contre.',
  },
  {
    title: 'Crédits utilisés / restants',
    body:
      'Facturation côté compte Winston (souvent ~1 crédit par mot analysé). Verifyk affiche ce que l’API renvoie.',
  },
]
