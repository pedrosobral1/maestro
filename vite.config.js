import express from 'express'
import { defineConfig } from 'vite'
import { apiNotFound, createApi } from './server/api.js'

export default defineConfig({
  server: {
    // Python environments, audio and charts live in the project folder; reloading on them is noise.
    watch: { ignored: ['**/.venv/**', '**/.venv-beats/**', '**/Recordings/**', '**/Charts/**'] },
  },
  build: {
    rollupOptions: {
      onwarn(warning, warn) {
        // lucide-react ships "use client" directives for React Server Components; they mean nothing here.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client')) return
        warn(warning)
      },
    },
  },
  plugins: [{
    name: 'maestro-local-api',
    configureServer(server) {
      const app = express()
      app.disable('x-powered-by')
      app.use(createApi())
      app.use('/api', apiNotFound)
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/api/')) return app(req, res, next)
        next()
      })
    },
  }],
})
