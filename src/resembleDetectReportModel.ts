/**
 * Map Resemble POST /api/v2/detect JSON (+ Menacraft envelope) → view model for the Detect Report UI.
 * Field names vary by API version; we try several aliases.
 */

import { isResembleResult } from './resembleSummary'

function asRecord(x: unknown): Record<string, unknown> | null {
  return x && typeof x === 'object' ? (x as Record<string, unknown>) : null
}

function pickStr(obj: Record<string, unknown> | null, keys: string[]): string | null {
  if (!obj) return null
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
    if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  }
  return null
}

function pickNum(obj: Record<string, unknown> | null, keys: string[]): number | null {
  if (!obj) return null
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && v.trim() && !Number.isNaN(Number(v))) return Number(v)
  }
  return null
}

export function formatResembleUtcLine(isoOrString: string | null): string | null {
  if (!isoOrString) return null
  const d = new Date(isoOrString)
  if (Number.isNaN(d.getTime())) return isoOrString
  const dd = String(d.getUTCDate()).padStart(2, '0')
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const yyyy = d.getUTCFullYear()
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const min = String(d.getUTCMinutes()).padStart(2, '0')
  return `${dd}/${mm}/${yyyy} ${hh}:${min} UTC`
}

export type ResembleVerdictVariant = 'fake' | 'real' | 'neutral'

export type ResembleDetectReportViewModel = {
  fileName: string
  subtitleLine: string
  verdictText: string
  verdictVariant: ResembleVerdictVariant
  mediaTypeLabel: string
  mediaSizeKb: string | null
  submittedAt: string | null
  author: string | null
  userId: string | null
  imageScoreLine: string | null
  checksumLine: string | null
  fileTypeRow: string
  fileNameRow: string
  statusRow: string
  dateSubmittedRow: string
  authorRow: string
  userIdRow: string
  sizeKbRow: string
  privacyRow: string
  md5Row: string
  detectLabel: string | null
  /** Libellé UI (ex. Fake / Real) */
  detectLabelDisplay: string
  /** Colonne Detect Results : IMAGE SCORE, AUDIO SCORE, … */
  aggregatedScoreLabel: string
  imageScore: string | null
  forgeryScore: string | null
  heatmapUrl: string | null
  mediaPreviewUrl: string | null
  intelligenceSnippet: string | null
  uuid: string | null
  hasC2pa: boolean
}

function filenameFromUrl(url: string): string | null {
  try {
    const u = new URL(url)
    const parts = u.pathname.split('/').filter(Boolean)
    const last = parts[parts.length - 1]
    if (last) return decodeURIComponent(last.split('?')[0])
  } catch {
    /* ignore */
  }
  return null
}

function normalizeLabel(raw: string | null): ResembleVerdictVariant {
  if (!raw) return 'neutral'
  const s = raw.toLowerCase()
  if (s.includes('fake') || s.includes('deepfake') || s.includes('synthetic')) return 'fake'
  if (s.includes('real') || s.includes('authentic') || s.includes('genuine')) return 'real'
  return 'neutral'
}

function verdictCopy(v: ResembleVerdictVariant): string {
  if (v === 'fake') return 'Deepfake Detected'
  if (v === 'real') return 'Likely Authentic'
  return 'Detection Complete'
}

function detectLabelForTable(raw: string | null): string {
  if (!raw?.trim()) return '—'
  const s = raw.trim()
  const lower = s.toLowerCase()
  if (lower === 'fake' || lower === 'real') return lower === 'fake' ? 'Fake' : 'Real'
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function aggregatedScoreLabelForMedia(mediaTypeLabel: string): string {
  if (mediaTypeLabel === 'Image') return 'IMAGE SCORE'
  if (mediaTypeLabel === 'Audio') return 'AUDIO SCORE'
  if (mediaTypeLabel === 'Video') return 'VIDEO SCORE'
  return 'AGGREGATED SCORE'
}

function formatImageScore(metrics: Record<string, unknown> | null): string | null {
  if (!metrics) return null
  const agg = pickStr(metrics, ['aggregated_score', 'image_score', 'score', 'confidence'])
  if (!agg) return null
  const n = Number(agg.replace(/%/g, '').trim())
  if (!Number.isNaN(n) && n <= 1 && n >= 0) return `${(n * 100).toFixed(2)}%`
  if (!Number.isNaN(n) && n <= 100) return `${n.toFixed(2)}%`
  return agg.includes('%') ? agg : `${agg}%`
}

export function buildResembleDetectReportView(data: unknown): ResembleDetectReportViewModel | null {
  if (!isResembleResult(data)) return null
  const root = data as Record<string, unknown>
  const item = asRecord(root.item)
  const metrics = asRecord(item?.metrics)
  const intel = asRecord(item?.intelligence)
  const urlUsed = typeof root.menacraft_resemble_url_used === 'string' ? root.menacraft_resemble_url_used.trim() : ''

  let fileName =
    pickStr(item, ['file_name', 'filename', 'original_filename', 'name', 'title']) ||
    (urlUsed ? filenameFromUrl(urlUsed) : null) ||
    'media'

  const mediaType = (pickStr(item, ['media_type', 'type', 'mime_type']) || 'unknown').toLowerCase()
  const mediaTypeLabel =
    mediaType.includes('image') || mediaType === 'image'
      ? 'Image'
      : mediaType.includes('audio')
        ? 'Audio'
        : mediaType.includes('video')
          ? 'Video'
          : mediaType.charAt(0).toUpperCase() + mediaType.slice(1)

  const sizeBytes = pickNum(item, ['file_size', 'size', 'size_bytes', 'bytes'])
  const sizeKbDirect = pickNum(item, ['size_kb', 'size_kilobytes'])
  let mediaSizeKb: string | null = null
  if (sizeKbDirect != null) mediaSizeKb = sizeKbDirect.toFixed(2)
  else if (sizeBytes != null) mediaSizeKb = (sizeBytes / 1024).toFixed(2)

  const rawDate = pickStr(item, ['created_at', 'submitted_at', 'updated_at', 'date', 'completed_at'])
  const submittedAt = formatResembleUtcLine(rawDate)

  const author =
    pickStr(item, ['author', 'user_email', 'email', 'submitted_by', 'account_email']) ||
    pickStr(root, ['user_email'])
  const userId = pickStr(item, ['user_id', 'account_id', 'submitter_id', 'uid'])

  const md5 = pickStr(item, ['md5', 'md5_hash', 'file_md5'])
  const checksum = pickStr(item, ['checksum', 'checksum_md5', 'hash']) || md5

  const labelRaw = pickStr(metrics, ['label', 'prediction', 'verdict'])
  const verdictVariant = normalizeLabel(labelRaw)
  const verdictText = verdictCopy(verdictVariant)

  const imageScore = formatImageScore(metrics)
  const imageScoreLine = imageScore ? `${mediaTypeLabel} ${imageScore.replace(/%$/, '')}%` : null
  const checksumLine = checksum ? `Checksum: ${checksum}` : null

  const forgeryN = pickNum(metrics, [
    'forgery_localization_score',
    'localization_score',
    'forgery_score',
    'tampering_score',
  ])
  const forgeryScore = forgeryN != null ? String(Math.round(forgeryN)) : pickStr(metrics, ['forgery_localization'])

  const heatmapUrl =
    pickStr(metrics, ['heatmap_url', 'heat_map_url', 'forgery_heatmap_url', 'visualization_url']) ||
    pickStr(item, ['heatmap_url', 'deepfake_visualization_url', 'visualization_url'])

  const isProbablyImage = mediaTypeLabel === 'Image'
  const mediaPreviewUrl =
    urlUsed && (isProbablyImage || /\.(jpe?g|png|gif|webp|jfif)(\?|$)/i.test(urlUsed)) ? urlUsed : null

  let intelligenceSnippet: string | null = null
  const intelDesc = intel?.description
  if (typeof intelDesc === 'string' && intelDesc.trim()) {
    intelligenceSnippet = intelDesc.length > 600 ? `${intelDesc.slice(0, 600)}…` : intelDesc
  }

  const privacyOn =
    item?.zero_retention_mode === true ||
    item?.privacy_mode === true ||
    root.zero_retention_mode === true

  const c2pa = item?.c2pa ?? item?.content_credentials ?? item?.credentials
  const hasC2pa = Boolean(c2pa && typeof c2pa === 'object')

  const subtitleLine = `${mediaTypeLabel} · ${submittedAt ?? '—'}`

  return {
    fileName,
    subtitleLine,
    verdictText,
    verdictVariant,
    mediaTypeLabel,
    mediaSizeKb,
    submittedAt,
    author,
    userId,
    imageScoreLine,
    checksumLine,
    fileTypeRow: mediaTypeLabel,
    fileNameRow: fileName,
    statusRow: verdictText,
    dateSubmittedRow: submittedAt ?? '—',
    authorRow: author ?? '—',
    userIdRow: userId ?? '—',
    sizeKbRow: mediaSizeKb ?? '—',
    privacyRow: privacyOn ? 'Enabled' : 'Disabled',
    md5Row: md5 ?? checksum ?? '—',
    detectLabel: labelRaw,
    detectLabelDisplay: detectLabelForTable(labelRaw),
    aggregatedScoreLabel: aggregatedScoreLabelForMedia(mediaTypeLabel),
    imageScore,
    forgeryScore,
    heatmapUrl,
    mediaPreviewUrl,
    intelligenceSnippet,
    uuid: pickStr(item, ['uuid', 'id']),
    hasC2pa,
  }
}
