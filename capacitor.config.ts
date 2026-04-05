import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Shell natif hybride : le contenu Web est celui de `dist` après `npm run build:cap`.
 * iOS : ouvrir le projet avec Xcode sur macOS (`npm run cap:open:ios`).
 */
const config: CapacitorConfig = {
  appId: 'com.verifyk.app',
  appName: 'Verifyk',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
  },
  ios: {
    contentInset: 'automatic',
  },
}

export default config
