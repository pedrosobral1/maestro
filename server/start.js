import express from 'express'
import { fileURLToPath } from 'node:url'
import { apiNotFound, createApi } from './api.js'

const app = express()
app.disable('x-powered-by')
app.use(createApi())
app.use('/api', apiNotFound)
app.use(express.static(fileURLToPath(new URL('../dist', import.meta.url))))
const hosted = process.env.MAESTRO_MODE === 'hosted'
const port = Number(process.env.PORT || 4173)
const host = hosted ? (process.env.MAESTRO_HOST || '127.0.0.1') : '127.0.0.1'
app.listen(port, host, () => process.stdout.write(`Maestro is ready on http://${host}:${port}\n`))
