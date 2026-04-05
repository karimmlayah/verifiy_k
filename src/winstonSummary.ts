export function isWinstonResult(data: unknown): boolean {
  return Boolean(
    data && typeof data === 'object' && (data as { menacraft_provider?: string }).menacraft_provider === 'winston',
  )
}

/** Winston renvoie un score « humain » 0–100 (plus c’est haut, plus le texte est jugé rédigé par un humain). */
export function summarizeWinston(data: unknown) {
  if (!isWinstonResult(data)) return null
  const o = data as Record<string, unknown>
  if (typeof o.score !== 'number') return null
  const human = Math.min(100, Math.max(0, Math.round(o.score)))
  return {
    humanScore: human,
    aiEstimate: Math.max(0, 100 - human),
    creditsUsed: typeof o.credits_used === 'number' ? o.credits_used : null,
    creditsRemaining: typeof o.credits_remaining === 'number' ? o.credits_remaining : null,
    language: typeof o.language === 'string' ? o.language : null,
    version: typeof o.version === 'string' ? o.version : null,
    readability: typeof o.readability_score === 'number' ? o.readability_score : null,
  }
}

export function winstonVerdict(humanScore: number): { label: string; tone: 'ok' | 'mid' | 'alert' } {
  if (humanScore >= 65) return { label: 'Plutôt humain', tone: 'ok' }
  if (humanScore >= 40) return { label: 'Indécis', tone: 'mid' }
  return { label: 'Plutôt IA', tone: 'alert' }
}
