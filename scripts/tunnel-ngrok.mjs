/**
 * Lance ngrok sur le port du front Vite (défaut 5173).
 * Prérequis : `npm run dev` déjà actif dans un autre terminal + ngrok installé et authentifié.
 *
 * Variables : NGROK_PORT (défaut 5173), ou VITE_PORT si tu alignes Vite dessus.
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
try {
  const { loadProjectEnv } = await import(path.join(root, 'server', 'loadProjectEnv.mjs'))
  loadProjectEnv(undefined)
} catch {
  // sans .env : OK
}

const port = String((process.env.NGROK_PORT || process.env.VITE_PORT || '5173').trim() || '5173')

console.log('')
console.log(`[tunnel] Cible : http://127.0.0.1:${port} (Vite — proxy /api, /trustlens, /source-cred)`)
console.log('[tunnel] Vérifie qu’un `npm run dev` tourne déjà, puis ouvre l’URL https://… affichée par ngrok.')
console.log('')

const child = spawn('ngrok', ['http', port], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env },
  shell: process.platform === 'win32',
})

child.on('error', (err) => {
  if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
    console.error(
      '\n[tunnel] ngrok introuvable dans le PATH.\n' +
        '  1) Télécharge : https://ngrok.com/download\n' +
        '  2) Compte gratuit : https://dashboard.ngrok.com → « Your Authtoken »\n' +
        '  3) Terminal : ngrok config add-authtoken <TOKEN>\n' +
        '  4) Relance : npm run tunnel\n',
    )
    process.exit(1)
  }
  console.error(err)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal) process.exit(1)
  process.exit(code ?? 0)
})
