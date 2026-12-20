/**
 * The chat page. `yarn web:build` writes it to web/dist, which the user agent serves; `yarn web:dev`
 * serves it with hot reload and forwards /api to the running user agent.
 */

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))
const demoRoot = resolve(root, '..')

export default defineConfig(({ mode }) => {
  // The demo's own .env, so the dev proxy finds the user agent on the port it listens on.
  const env = loadEnv(mode, demoRoot, '')
  return {
    root,
    plugins: [react()],
    build: { outDir: resolve(root, 'dist'), emptyOutDir: true },
    server: {
      proxy: { '/api': `http://localhost:${env.USER_AGENT_PORT || 4000}` },
      // The page imports the event protocol from the user agent's sources.
      fs: { allow: [demoRoot] },
    },
  }
})
