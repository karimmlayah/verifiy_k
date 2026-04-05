/**
 * En navigateur (dev/prod web), les chemins restent relatifs → proxy Vite ou même origine.
 * En appli Capacitor (WebView), définir VITE_API_BASE_URL vers un serveur qui expose
 * /api, /unified-post-analysis, /trustlens, /source-cred (reverse proxy recommandé).
 */
export function getApiBase(): string {
  const b = import.meta.env.VITE_API_BASE_URL?.trim() ?? ''
  return b.replace(/\/$/, '')
}

export function apiUrl(path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`
  const base = getApiBase()
  return base ? `${base}${p}` : p
}
