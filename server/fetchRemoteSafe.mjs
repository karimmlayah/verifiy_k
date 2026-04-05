import axios from 'axios'

const PRIVATE_HOST_RE = [
  /^localhost$/i,
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^0\.0\.0\.0$/,
  /^::1$/i,
  /^\[::1\]$/i,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
]

/**
 * @param {string} raw
 * @returns {{ error: string } | { url: URL, href: string }}
 */
export function parsePublicHttpUrl(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return { error: 'URL vide.' }
  let u
  try {
    u = new URL(s)
  } catch {
    return { error: 'URL invalide.' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { error: 'Seules les URL http(s) sont autorisées.' }
  }
  const host = u.hostname
  for (const re of PRIVATE_HOST_RE) {
    if (re.test(host)) {
      return { error: 'Cette URL (réseau privé ou local) n’est pas autorisée.' }
    }
  }
  return { url: u, href: u.href }
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'

/**
 * @param {string} href
 * @param {{ maxBytes: number, timeoutMs?: number, headers?: Record<string, string>, browserLike?: boolean }} opts
 */
export async function fetchUrlAsBuffer(href, { maxBytes, timeoutMs = 45_000, headers = {}, browserLike = false }) {
  const baseHeaders = browserLike
    ? {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'fr,en-US;q=0.9,en;q=0.8',
        'Cache-Control': 'no-cache',
      }
    : {
        'User-Agent': 'VerifykFetch/1.0',
        Accept: 'text/html, text/plain, image/*, video/*, */*;q=0.1',
      }
  const r = await axios.get(href, {
    responseType: 'arraybuffer',
    maxContentLength: maxBytes,
    maxBodyLength: maxBytes,
    timeout: timeoutMs,
    validateStatus: () => true,
    maxRedirects: 5,
    headers: { ...baseHeaders, ...headers },
  })
  if (r.status < 200 || r.status >= 400) {
    return { ok: false, error: `Téléchargement HTTP ${r.status}`, status: r.status }
  }
  const buf = Buffer.from(r.data)
  if (buf.length > maxBytes) {
    return { ok: false, error: `Contenu trop volumineux (max. ${maxBytes} octets).` }
  }
  const ct = String(r.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  return { ok: true, buffer: buf, contentType: ct, status: r.status }
}

/**
 * @param {string} href
 * @param {{ maxBytes: number, timeoutMs?: number, headers?: Record<string, string>, browserLike?: boolean }} opts
 */
export async function fetchUrlAsString(href, opts) {
  const r = await fetchUrlAsBuffer(href, opts)
  if (!r.ok) return r
  const text = r.buffer.toString('utf8')
  return { ok: true, text, contentType: r.contentType, status: r.status }
}
