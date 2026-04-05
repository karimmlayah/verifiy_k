import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import ffmpegPathStatic from 'ffmpeg-static'

const execFileAsync = promisify(execFile)

/** Sur Windows, vérifie l’en-tête MZ (évite spawn EFTYPE si ffmpeg-static pointe vers un ELF ou un fichier corrompu). */
function isWindowsPeExecutable(filePath) {
  if (process.platform !== 'win32') return true
  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false
    const fd = fs.openSync(filePath, 'r')
    const buf = Buffer.alloc(2)
    fs.readSync(fd, buf, 0, 2, 0)
    fs.closeSync(fd)
    return buf[0] === 0x4d && buf[1] === 0x5a
  } catch {
    return false
  }
}

/** Chemin absolu vers where.exe (certaines sessions PowerShell n’ont pas System32 dans le PATH). */
function windowsWhereExecutable() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const s32 = path.join(root, 'System32', 'where.exe')
  if (fs.existsSync(s32)) return s32
  const sn = path.join(root, 'Sysnative', 'where.exe')
  if (fs.existsSync(sn)) return sn
  return null
}

/** Parcourt PATH à la main (fonctionne même si where.exe est introuvable). */
function ffmpegPathsFromPathEnv() {
  const out = []
  const sep = process.platform === 'win32' ? ';' : ':'
  const raw = process.env.PATH || process.env.Path || ''
  for (const dir of raw.split(sep)) {
    const d = dir.trim().replace(/^"+|"+$/g, '')
    if (!d) continue
    try {
      const candidate =
        process.platform === 'win32' ? path.join(d, 'ffmpeg.exe') : path.join(d, 'ffmpeg')
      if (fs.existsSync(candidate) && (process.platform !== 'win32' || isWindowsPeExecutable(candidate))) {
        out.push(candidate)
      }
    } catch {
      /* ignore */
    }
  }
  return out
}

/** Raccourci winget : souvent %LocalAppData%\Microsoft\WinGet\Links\ffmpeg.exe */
function wingetFfmpegAlias() {
  const out = []
  const la = process.env.LOCALAPPDATA
  if (la && process.platform === 'win32') {
    const links = path.join(la, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe')
    if (fs.existsSync(links) && isWindowsPeExecutable(links)) out.push(links)
  }
  return out
}

function findFfmpegExeRecursive(dir, maxDepth, depth = 0) {
  const found = []
  if (depth > maxDepth) return found
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return found
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      found.push(...findFfmpegExeRecursive(p, maxDepth, depth + 1))
    } else if (e.name.toLowerCase() === 'ffmpeg.exe' && isWindowsPeExecutable(p)) {
      found.push(p)
    }
  }
  return found
}

/**
 * WinGet installe Gyan.FFmpeg sous Packages sans toujours mettre à jour le PATH de Cursor/VS Code.
 * On fouille les dossiers dont le nom ressemble à Gyan…FFmpeg.
 */
function ffmpegFromWingetGyanPackages() {
  const out = []
  if (process.platform !== 'win32') return out
  const base = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages')
  if (!fs.existsSync(base)) return out
  try {
    for (const name of fs.readdirSync(base)) {
      if (!/Gyan.*FFmpeg|FFmpeg.*Gyan/i.test(name)) continue
      const pkgDir = path.join(base, name)
      for (const h of findFfmpegExeRecursive(pkgDir, 10)) {
        if (!out.includes(h)) out.push(h)
      }
    }
  } catch {
    /* ignore */
  }
  return out
}

function ffmpegPathsFromSystem() {
  const paths = []
  if (process.platform === 'win32') {
    const whereBin = windowsWhereExecutable()
    if (whereBin) {
      try {
        const text = execFileSync(whereBin, ['ffmpeg'], {
          encoding: 'utf8',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        for (const line of text.split(/\r?\n/)) {
          const t = line.trim()
          if (t && fs.existsSync(t) && isWindowsPeExecutable(t)) paths.push(t)
        }
      } catch {
        /* where n’a rien trouvé */
      }
    }
    for (const p of ffmpegPathsFromPathEnv()) {
      if (!paths.includes(p)) paths.push(p)
    }
  } else {
    try {
      const text = execFileSync('which', ['-a', 'ffmpeg'], { encoding: 'utf8' })
      for (const line of text.split('\n')) {
        const t = line.trim()
        if (t && fs.existsSync(t)) paths.push(t)
      }
    } catch {
      /* ignore */
    }
  }
  return paths
}

function buildFfmpegCandidateList() {
  const list = []
  const envPath = process.env.FFMPEG_PATH?.trim()
  if (envPath) list.push(path.resolve(envPath))
  for (const p of wingetFfmpegAlias()) {
    if (!list.includes(p)) list.push(p)
  }
  for (const p of ffmpegFromWingetGyanPackages()) {
    if (!list.includes(p)) list.push(p)
  }
  if (ffmpegPathStatic) list.push(ffmpegPathStatic)
  for (const p of ffmpegPathsFromSystem()) {
    if (p && !list.includes(p)) list.push(p)
  }
  return list
}

let cachedFfmpegExe = null

async function resolveFfmpegExecutable() {
  if (cachedFfmpegExe) return cachedFfmpegExe

  const notes = []
  for (const bin of buildFfmpegCandidateList()) {
    if (!bin) continue
    if (process.platform === 'win32' && !isWindowsPeExecutable(bin)) {
      notes.push(`${bin} : ignoré (pas un .exe Windows valide — souvent mauvaise arch. après npm install).`)
      continue
    }
    try {
      await execFileAsync(bin, ['-hide_banner', '-version'], {
        timeout: 15000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      })
      cachedFfmpegExe = bin
      console.log(`[menacraft] FFmpeg utilisé : ${bin}`)
      return bin
    } catch (e) {
      const msg = e && typeof e === 'object' && 'code' in e ? `${e.code} ${e.message}` : String(e)
      notes.push(`${bin} : ${msg}`)
    }
  }

  throw new Error(
    `${notes.join('\n')}\n\n` +
      'Solution Windows (spawn EFTYPE) : installez FFmpeg système puis rouvrez le terminal :\n' +
      '  winget install --id Gyan.FFmpeg -e\n' +
      'ou définissez dans .env : FFMPEG_PATH=C:\\\\chemin\\\\vers\\\\ffmpeg.exe\n' +
      'Optionnel : supprimez node_modules et relancez npm install sur cette machine (pas de copie depuis WSL/Linux).',
  )
}

function extFromFile({ mimetype = '', originalname = '' }) {
  const n = originalname.toLowerCase()
  const m = mimetype.toLowerCase()
  const mExt = n.match(/(\.[a-z0-9]{2,5})$/)
  if (mExt && /\.(mp4|m4v|mov|webm|mkv|avi|mpeg|mpg|3gp|3g2|ts|mts|m2ts|wmv|flv)$/i.test(mExt[1])) {
    return mExt[1].toLowerCase()
  }
  if (m.includes('webm')) return '.webm'
  if (m.includes('quicktime')) return '.mov'
  if (m.includes('matroska')) return '.mkv'
  if (m.includes('x-msvideo')) return '.avi'
  return '.mp4'
}

function unlinkIfExists(p) {
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p)
  } catch {
    /* ignore */
  }
}

function readFrameOutput(tmp) {
  const outJpg = path.join(tmp, 'frame.jpg')
  const outPng = path.join(tmp, 'frame.png')
  if (fs.existsSync(outJpg)) {
    const st = fs.statSync(outJpg)
    if (st.size > 32) {
      return {
        buffer: fs.readFileSync(outJpg),
        contentType: 'image/jpeg',
        filename: 'video-frame.jpg',
      }
    }
  }
  if (fs.existsSync(outPng)) {
    const st = fs.statSync(outPng)
    if (st.size > 32) {
      return {
        buffer: fs.readFileSync(outPng),
        contentType: 'image/png',
        filename: 'video-frame.png',
      }
    }
  }
  return null
}

async function runFfmpeg(executable, args) {
  try {
    await execFileAsync(executable, args, {
      maxBuffer: 100 * 1024 * 1024,
      windowsHide: true,
    })
    return { ok: true, stderr: '' }
  } catch (e) {
    const stderr =
      e && typeof e === 'object' && e.stderr != null
        ? Buffer.isBuffer(e.stderr)
          ? e.stderr.toString('utf8')
          : String(e.stderr)
        : e instanceof Error
          ? e.message
          : String(e)
    return { ok: false, stderr: stderr.trim() }
  }
}

/**
 * Extrait une frame (JPEG ou PNG) depuis un buffer vidéo.
 * FFmpeg : FFMPEG_PATH → ffmpeg-static (si .exe valide) → ffmpeg sur le PATH (where / which).
 */
export async function extractFrameFromVideo(buffer, { mimetype = '', originalname = '' } = {}) {
  const ffmpegExe = await resolveFfmpegExecutable()

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'menacraft-vid-'))
  const ext = extFromFile({ mimetype, originalname })
  const inPath = path.join(tmp, `input${ext}`)
  const outJpg = path.join(tmp, 'frame.jpg')
  const outPng = path.join(tmp, 'frame.png')

  const base = ['-hide_banner', '-loglevel', 'error', '-y']
  const probe = ['-analyzeduration', '100M', '-probesize', '100M']

  /** @type {string[][]} */
  const strategies = [
    [...base, ...probe, '-i', inPath, '-frames:v', '1', '-q:v', '3', outJpg],
    [...base, ...probe, '-ss', '0.1', '-i', inPath, '-frames:v', '1', '-q:v', '3', outJpg],
    [...base, ...probe, '-ss', '0.5', '-i', inPath, '-frames:v', '1', '-q:v', '3', outJpg],
    [...base, ...probe, '-ss', '1', '-i', inPath, '-frames:v', '1', '-q:v', '3', outJpg],
    [...base, '-i', inPath, '-ss', '0.25', '-frames:v', '1', '-q:v', '3', outJpg],
    [...base, '-i', inPath, '-ss', '1', '-frames:v', '1', '-q:v', '3', outJpg],
    [...base, '-i', inPath, '-frames:v', '1', '-q:v', '3', outJpg],
    [...base, '-fflags', '+genpts', '-i', inPath, '-frames:v', '1', '-q:v', '3', outJpg],
    [...base, '-i', inPath, '-vf', 'select=eq(n\\,0)', '-vsync', 'vfr', '-frames:v', '1', outPng],
    [...base, '-i', inPath, '-vframes', '1', '-f', 'image2', outJpg],
  ]

  const stderrLog = []

  try {
    fs.writeFileSync(inPath, buffer)

    for (let i = 0; i < strategies.length; i++) {
      unlinkIfExists(outJpg)
      unlinkIfExists(outPng)
      const { ok, stderr } = await runFfmpeg(ffmpegExe, strategies[i])
      if (stderr) stderrLog.push(`[tentative ${i + 1}] ${stderr.slice(0, 600)}`)
      if (ok) {
        const frame = readFrameOutput(tmp)
        if (frame) return frame
      }
    }

    const tail = stderrLog.filter(Boolean).join('\n')
    throw new Error(
      tail
        ? `FFmpeg n’a pas pu produire d’image.\n${tail}`
        : 'FFmpeg n’a pas pu produire d’image (aucune sortie).',
    )
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

export async function extractJpegFrameFromVideo(buffer, opts) {
  const r = await extractFrameFromVideo(buffer, opts)
  return r.buffer
}
