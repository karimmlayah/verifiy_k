/**
 * Extrait une URL d’image candidate depuis le HTML (Open Graph / Twitter).
 * @param {string} html
 * @param {string} baseHref URL de la page (résolution des URLs relatives)
 */
export function extractOgImageUrl(html, baseHref) {
  if (!html || !baseHref) return null
  const patterns = [
    /<meta\s+[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i,
    /<meta\s+[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i,
    /<meta\s+[^>]*name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i,
    /<meta\s+[^>]*name=["']twitter:image:src["'][^>]*content=["']([^"']+)["']/i,
  ]
  for (const re of patterns) {
    const m = html.match(re)
    if (m?.[1]) {
      try {
        const u = new URL(m[1].trim(), baseHref).href
        if (u.startsWith('http')) return u
      } catch {
        /* next */
      }
    }
  }
  return null
}
