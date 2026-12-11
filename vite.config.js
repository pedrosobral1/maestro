import express from 'express'
import { defineConfig } from 'vite'
import { createApi } from './server/api.js'

export default defineConfig({
  plugins: [{
    name: 'maestro-local-api',
    configureServer(server) {
      const app = express()
      app.disable('x-powered-by')
      app.use(createApi())
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/api/')) return app(req, res, next)
        next()
      })
    },
  }],
})
