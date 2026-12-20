// Sandboxed harmony analyser for hosted Maestro (deploy/maestro-analyzer.service).
// It runs the same code as local /api/analyze, as its own user with no network, and answers only
// on a Unix socket that the Maestro service can reach. One analysis at a time.
import { createServer } from 'node:http'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectChords } from './analysis.js'

const socket = process.env.MAESTRO_ANALYZER_SOCKET
const maxBytes = 20 * 1024 * 1024
if (!socket) throw new Error('Set MAESTRO_ANALYZER_SOCKET.')

function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw Object.assign(new Error('Choose a recording under 20 MB for analysis.'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

let busy = false
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/analyze') return reply(res, 404, { error: 'Not found.' })
  if (busy) return reply(res, 429, { error: 'Another analysis is running. Try again shortly.' })
  busy = true
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5 * 60_000)
  let workdir
  try {
    const audio = await readBody(req)
    if (!audio.length) return reply(res, 400, { error: 'Choose an audio recording.' })
    workdir = await mkdtemp(join(tmpdir(), 'maestro-analysis-'))
    const input = join(workdir, 'recording')
    await writeFile(input, audio, { mode: 0o600 })
    reply(res, 200, await detectChords(input, workdir, controller.signal, { includeKey: true, includeBeats: true }))
  } catch (error) {
    if (controller.signal.aborted) return reply(res, 504, { error: 'Harmony analysis timed out. Try a shorter recording.' })
    if (!error.status) console.error(error)
    reply(res, error.status || 500, { error: error.status ? error.message : 'Harmony analysis could not finish.' })
  } finally {
    clearTimeout(timer)
    if (workdir) await rm(workdir, { recursive: true, force: true }).catch(console.error)
    busy = false
  }
})
server.requestTimeout = 6 * 60_000

process.umask(0o007) // socket readable and writable by the service group only
await unlink(socket).catch(error => { if (error.code !== 'ENOENT') throw error })
server.listen(socket, () => console.log(`Maestro analyser is ready on ${socket}`))
