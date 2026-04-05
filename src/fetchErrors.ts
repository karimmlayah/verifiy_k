/**
 * Remplace le message navigateur peu parlant « Failed to fetch » par des pistes concrètes.
 */
export function friendlyFetchError(e: unknown, context?: string): string {
  const raw = e instanceof Error ? e.message : String(e)
  const lower = raw.toLowerCase()
  const looksLikeNetwork =
    raw === 'Failed to fetch' ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed')

  if (!looksLikeNetwork) return raw

  const prefix = context ? `${context} — ` : ''
  return (
    `${prefix}Connexion impossible (serveur arrêté, mauvais port ou pare-feu). ` +
    `Garde \`npm run dev\` actif : le proxy Vite envoie \`/trustlens\` → TrustLens (\`TRUSTLENS_PORT\`, défaut 8000), \`/source-cred\` → crédibilité source (\`SOURCE_CREDIBILITY_PORT\`, défaut 8090), \`/api\` / \`/unified-post-analysis\` → Express (\`API_PORT\`, défaut 8787). ` +
    `Lance les processus Python/Node correspondants, aligne \`.env\` avec \`vite.config.ts\`, puis redémarre Vite. ` +
    `Sur un autre appareil ou Capacitor, définis \`VITE_API_BASE_URL\` vers la machine qui héberge ces routes. ` +
    `Astuce : lance \`npm run dev\` (script racine) plutôt que \`npm run dev:vite\` seul — il démarre aussi Express, TrustLens et source-cred si Python est OK.`
  )
}
