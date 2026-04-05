import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
// ESM helper without TS types
// @ts-expect-error — loadProjectEnv.mjs has no .d.ts
import { loadProjectEnv } from './server/loadProjectEnv.mjs'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  loadProjectEnv(mode)
  const apiPort = process.env.API_PORT?.trim() || '8787'
  const trustlensPort = process.env.TRUSTLENS_PORT?.trim() || '8000'
  const sourceCredPort = process.env.SOURCE_CREDIBILITY_PORT?.trim() || '8090'
  const apiProxy = {
    // Synthèse partie 4 — route Express dédiée (évite les 404 « Cannot POST /api » si le proxy générique pose problème)
    '/unified-post-analysis': {
      target: `http://127.0.0.1:${apiPort}`,
      changeOrigin: true,
    },
    '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true },
    // Partie 2 — API Python TrustLens (CLIP) : lancer uvicorn dans trustlens-api sur ce port
    '/trustlens': {
      target: `http://127.0.0.1:${trustlensPort}`,
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/trustlens/, ''),
    },
    // Partie 3 — crédibilité de la source (FastAPI source_credibility_api)
    '/source-cred': {
      target: `http://127.0.0.1:${sourceCredPort}`,
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/source-cred/, ''),
    },
  }
  const capacitor = process.env.CAP_BUILD === '1'
  return {
    base: capacitor ? './' : '/',
    plugins: [react()],
    // Tunnels (ngrok, etc.) : sans ça, GET / → 403 « host is not allowed »
    server: { proxy: apiProxy, allowedHosts: true },
    preview: { proxy: apiProxy, allowedHosts: true },
  }
})
