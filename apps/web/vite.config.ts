import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const api = 'http://127.0.0.1:' + (process.env.API_PORT ?? '3000')

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  server: {
    host: process.env.WEB_HOST ?? '127.0.0.1',
    port: Number(process.env.WEB_PORT ?? '5173'),
    strictPort: true,
    proxy: {
      // Monica summaries can take several minutes; this entry must stay before the general /api one.
      '^/api/videos/[^/]+/summary$': {target: api, timeout: 420_000, proxyTimeout: 420_000},
      '/api': {target: api, timeout: 180_000, proxyTimeout: 180_000},
    },
  },
})
