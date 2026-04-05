/**
 * Même ordre de fusion que Vite (loadEnv) : .env → .env.local → .env.[mode] → .env.[mode].local
 * (chaque fichier suivant écrase les clés précédentes). Évite un décalage API_PORT entre le proxy Vite et Express.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * @param {string | undefined} viteMode - Mode Vite (defineConfig) ; sinon dérivé de NODE_ENV.
 */
export function loadProjectEnv(viteMode) {
  // Si API_PORT est déjà défini (shell, scripts/dev.mjs), ne pas l’écraser par .env
  // (évite deux processus sur des ports différents + requêtes qui tombent sur une vieille API).
  const preserveApiPort = process.env.API_PORT
  const mode =
    viteMode ?? (process.env.NODE_ENV === 'production' ? 'production' : 'development')
  const files = [
    path.join(root, '.env'),
    path.join(root, '.env.local'),
    path.join(root, `.env.${mode}`),
    path.join(root, `.env.${mode}.local`),
  ]
  for (const filePath of files) {
    if (existsSync(filePath)) dotenv.config({ path: filePath, override: true })
  }
  if (preserveApiPort !== undefined && String(preserveApiPort).trim() !== '') {
    process.env.API_PORT = preserveApiPort
  }
}
