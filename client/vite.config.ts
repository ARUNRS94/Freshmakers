import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// the commit being built, so a reported problem says which version it happened on
const version = (process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev').slice(0, 7)

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  server: {
    host: true,
    proxy: { '/api': 'http://localhost:4000' },
  },
})
