/**
 * Lance l’API Express, TrustLens (uvicorn), Source Credibility (uvicorn) et Vite.
 *
 * Désactiver TrustLens : TRUSTLENS_AUTOSTART=0
 * Désactiver Source Credibility : SOURCE_CREDIBILITY_AUTOSTART=0
 * Python : TRUSTLENS_PYTHON / SOURCE_CREDIBILITY_PYTHON (défaut : python).
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { loadProjectEnv } from '../server/loadProjectEnv.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const node = process.execPath

loadProjectEnv(undefined)

const api = spawn(node, [path.join(root, 'server', 'index.mjs')], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env },
})

const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const vite = spawn(node, [viteBin], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env },
})

const trustlensAutoRaw = (process.env.TRUSTLENS_AUTOSTART ?? '1').trim().toLowerCase()
const trustlensAuto = trustlensAutoRaw !== '0' && trustlensAutoRaw !== 'false' && trustlensAutoRaw !== 'off'
const trustlensPort = (process.env.TRUSTLENS_PORT ?? '8000').trim() || '8000'
const trustlensPy = (process.env.TRUSTLENS_PYTHON ?? 'python').trim() || 'python'
const trustlensDir = path.join(root, 'trustlens-api')

/** @type {import('node:child_process').ChildProcess | null} */
let trustlens = null
if (trustlensAuto) {
  trustlens = spawn(
    trustlensPy,
    ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', trustlensPort],
    {
      cwd: trustlensDir,
      stdio: 'inherit',
      env: { ...process.env },
    },
  )
  trustlens.on('error', (err) => {
    console.error(
      '[trustlens] impossible de lancer uvicorn (Python dans le PATH ? pip install -r trustlens-api/requirements.txt ?) :',
      err.message,
    )
  })
  trustlens.on('exit', (code, signal) => {
    if (shuttingDown) return
    if (code != null && code !== 0) {
      console.error(
        `[trustlens] processus arrêté (code ${code}${signal ? `, ${signal}` : ''}). Le proxy /trustlens renverra 502 jusqu’au redémarrage.`,
      )
    }
  })
  console.error(`[trustlens] http://127.0.0.1:${trustlensPort} (CLIP — premier chargement peut prendre ~1 min)`)
}

const sourceCredAutoRaw = (process.env.SOURCE_CREDIBILITY_AUTOSTART ?? '1').trim().toLowerCase()
const sourceCredAuto =
  sourceCredAutoRaw !== '0' && sourceCredAutoRaw !== 'false' && sourceCredAutoRaw !== 'off'
const sourceCredPort = (process.env.SOURCE_CREDIBILITY_PORT ?? '8090').trim() || '8090'
const sourceCredPy = (process.env.SOURCE_CREDIBILITY_PYTHON ?? 'python').trim() || 'python'
const sourceCredDir = path.join(root, 'source_credibility_api')

if (trustlensAuto && sourceCredAuto && trustlensPort === sourceCredPort) {
  console.error(
    `[dev] TRUSTLENS_PORT et SOURCE_CREDIBILITY_PORT sont identiques (${trustlensPort}). ` +
      'Ils doivent différer (ex. 8000 et 8090) : sinon le proxy /source-cred peut viser la mauvaise API (404 sur /analyze-post-url).',
  )
  process.exit(1)
}

const apiPort = (process.env.API_PORT ?? '8787').trim() || '8787'
if (sourceCredAuto && apiPort === sourceCredPort) {
  console.error(
    `[dev] API_PORT et SOURCE_CREDIBILITY_PORT sont identiques (${apiPort}). ` +
      'Le proxy Vite envoie /api vers l’API Node : si ce port est celui de source-credibility, tu obtiens « Cannot POST /api ». ' +
      'Mets API_PORT=8787 (Express) et SOURCE_CREDIBILITY_PORT=8090 par exemple.',
  )
  process.exit(1)
}
if (trustlensAuto && apiPort === trustlensPort) {
  console.error(
    `[dev] API_PORT et TRUSTLENS_PORT sont identiques (${apiPort}). Corrige .env pour des ports distincts.`,
  )
  process.exit(1)
}

/** @type {import('node:child_process').ChildProcess | null} */
let sourceCred = null
if (sourceCredAuto) {
  sourceCred = spawn(
    sourceCredPy,
    [
      '-m',
      'uvicorn',
      'main:app',
      '--host',
      '127.0.0.1',
      '--port',
      sourceCredPort,
      '--reload',
    ],
    {
      cwd: sourceCredDir,
      stdio: 'inherit',
      env: { ...process.env },
    },
  )
  sourceCred.on('error', (err) => {
    console.error(
      '[source-cred] impossible de lancer uvicorn (pip install -r source_credibility_api/requirements.txt ?) :',
      err.message,
    )
  })
  sourceCred.on('exit', (code, signal) => {
    if (shuttingDown) return
    if (code != null && code !== 0) {
      console.error(
        `[source-cred] processus arrêté (code ${code}${signal ? `, ${signal}` : ''}). Proxy /source-cred → 502.`,
      )
    }
  })
  console.error(`[source-cred] http://127.0.0.1:${sourceCredPort} (crédibilité source)`)
}

let shuttingDown = false

function killChild(child) {
  if (!child?.pid || child.killed) return
  try {
    child.kill()
  } catch {
    /* ignore */
  }
}

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  killChild(api)
  killChild(trustlens)
  killChild(sourceCred)
  killChild(vite)
}

api.on('error', (err) => {
  console.error('[api]', err.message)
  shutdown()
  process.exit(1)
})

vite.on('error', (err) => {
  console.error('[vite]', err.message)
  shutdown()
  process.exit(1)
})

api.on('exit', (code, signal) => {
  if (shuttingDown) return
  console.error(`[api] process exited${code != null ? ` (code ${code})` : ''}${signal ? ` (${signal})` : ''}`)
  killChild(vite)
  process.exit(code ?? 1)
})

vite.on('exit', (code, signal) => {
  if (shuttingDown) return
  console.error(`[vite] process exited${code != null ? ` (code ${code})` : ''}${signal ? ` (${signal})` : ''}`)
  killChild(api)
  process.exit(code ?? 0)
})

process.on('SIGINT', () => {
  shutdown()
  process.exit(0)
})

process.on('SIGTERM', () => {
  shutdown()
  process.exit(0)
})
