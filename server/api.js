import express from 'express'
import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { link, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { pipeline } from 'node:stream/promises'
import pg from 'pg'
import { configuredAccounts } from './accounts.js'
import { configuredLibrary } from './library.js'
import { editDraft, readExistingDrafts } from './drafts.js'
import { estimateKey } from './key.js'
import { listRecordings, recordingFile } from './recordings.js'

import { recordingsDir } from './workspace.js'

const run = promisify(execFile)
const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i
const demoFile = join(recordingsDir, 'Tangos_general_1st.m4a')
const host = process.env.MAESTRO_VAMP_HOST || '/opt/homebrew/opt/vamp-plugin-sdk/bin/vamp-simple-host'
const python = fileURLToPath(new URL('../.venv/bin/python', import.meta.url))
const guitarScript = fileURLToPath(new URL('./isolate-guitar.py', import.meta.url))
const beatsPython = fileURLToPath(new URL('../.venv-beats/bin/python', import.meta.url))
const beatsScript = fileURLToPath(new URL('./track-beats.py', import.meta.url))

async function decodeAudio(input, workdir, signal, mono) {
  const wav = join(workdir, 'analysis.wav')
  try {
    const channels = mono ? ['-c', '1'] : []
    await run('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16', ...channels, input, wav], {
      timeout: 60_000, signal,
    })
  } catch {
    const error = new Error('Could not decode this recording. Try a WAV, M4A, or MP3 file.')
    error.status = 422
    throw error
  }
  return wav
}

async function detectChords(input, workdir, signal, { includeKey, includeBeats }) {
  const wav = await decodeAudio(input, workdir, signal, true)
  let stdout
  try {
    ({ stdout } = await run(host, ['nnls-chroma:chordino:simplechord', wav], {
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
      signal,
    }))
  } catch {
    throw new Error('Chordino could not finish. Check that the Vamp host and Chordino plugin are installed.')
  }

  const events = Array.from(stdout.matchAll(/^\s*(\d+(?:\.\d+)?):[ \t]+(\S[^\r\n]*)$/gm), ([, seconds, label], index) => ({
    id: String(index),
    time: Number(seconds),
    label: label.trim(),
  }))
  if (!events.length) throw new Error('Chordino returned no chord events.')
  const result = { detector: 'Chordino', events }
  if (includeKey) {
    try {
      const chroma = await run(host, ['nnls-chroma:nnls-chroma:bothchroma', wav], {
        timeout: 120_000, maxBuffer: 64 * 1024 * 1024, signal,
      })
      result.key = estimateKey(chroma.stdout)
    } catch (error) {
      if (signal.aborted) throw error
      process.stderr.write((error.stderr || error.message) + '\n')
      result.key = null
    }
  }
  if (includeBeats) {
    try {
      const beats = await run(beatsPython, [beatsScript, wav], { timeout: 180_000, signal, maxBuffer: 4 * 1024 * 1024 })
      result.beatGrid = JSON.parse(beats.stdout)
    } catch (error) {
      if (signal.aborted) throw error
      process.stderr.write((error.stderr || error.message) + '\n')
      result.beatGrid = null
      result.beatError = error.code === 'ENOENT'
        ? 'Install the beat tracker using the Maestro README.'
        : 'Beat detection could not finish.'
    }
  }
  return result
}

async function isolateGuitar(input, workdir, signal, res) {
  const wav = await decodeAudio(input, workdir, signal, false)
  const output = join(workdir, 'guitar.wav')
  try {
    await run(python, [guitarScript, wav, output], { timeout: 600_000, signal })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install the local guitar separator using the Maestro README.')
    if (signal.aborted) return
    process.stderr.write((error.stderr || error.message) + '\n')
    throw new Error('Guitar isolation could not finish. Try a shorter recording or check the local separator setup.')
  }
  res.type('audio/wav')
  await pipeline(createReadStream(output), res, { signal })
}

async function saveRecording(stem, wave) {
  const workdir = await mkdtemp(join(recordingsDir, '.maestro-'))
  const temporary = join(workdir, 'recording.wav')
  try {
    await writeFile(temporary, wave, { mode: 0o600 })
    const lastModified = Math.trunc((await stat(temporary)).mtimeMs)
    for (let index = 1; ; index++) {
      const name = stem + (index === 1 ? '' : ' (' + index + ')') + '.wav'
      try {
        await link(temporary, join(recordingsDir, name))
        return { name, lastModified }
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
    }
  } finally {
    await rm(workdir, { recursive: true, force: true }).catch(error => console.error(error))
  }
}

export function createApi() {
  const router = express.Router()
  const hosted = process.env.MAESTRO_MODE === 'hosted'
  const database = hosted && process.env.MAESTRO_DATABASE_URL
    ? new pg.Pool({ connectionString: process.env.MAESTRO_DATABASE_URL }) : undefined
  const accounts = hosted ? configuredAccounts(database) : null
  const library = configuredLibrary(process.env, { database, authenticateSession: accounts?.authenticateSession })
  if (hosted && !library) throw new Error('Configure the private library before starting hosted Maestro.')
  // The local server reads and writes the Recordings folder. Refuse any other Host so a web page
  // cannot reach it through DNS rebinding (a hostile domain that resolves to 127.0.0.1).
  if (!hosted) router.use('/api', (req, res, next) => {
    if (localHost.test(req.get('Host') ?? '')) return next()
    res.status(403).json({ error: 'Open Maestro at http://127.0.0.1.' })
  })
  router.get('/api/health', async (_req, res) => {
    try {
      if (database) await database.query('SELECT 1')
      res.json({ ok: true })
    } catch {
      res.status(503).json({ ok: false })
    }
  })
  router.get('/api/workspace', (_req, res) => res.json({ local: !hosted, library: Boolean(library), accounts: Boolean(accounts) }))
  if (accounts) router.use('/api/account', accounts.router)
  if (library) router.use('/api/library', library)
  const allowLocal = (req, res, next) => {
    if (req.get('X-Maestro-Local') !== '1' || req.get('Sec-Fetch-Site') === 'cross-site') {
      return res.status(403).json({ error: 'Open Maestro locally to process audio.' })
    }
    next()
  }
  if (hosted) return router
  let busy = false
  let demoAnalysis
  const readAudio = express.raw({ type: 'application/octet-stream', limit: '100mb' })
  const processAudio = handler => async (req, res) => {
    const isDemo = req.query.demo === '1'
    if (!isDemo && !req.body?.length) return res.status(400).json({ error: 'Choose an audio file first.' })
    if (busy) return res.status(429).json({ error: 'Audio processing is already running. Try again in a moment.' })

    busy = true
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    let workdir
    try {
      workdir = await mkdtemp(join(tmpdir(), 'maestro-'))
      const input = isDemo ? demoFile : join(workdir, 'recording')
      if (!isDemo) await writeFile(input, req.body)
      controller.signal.throwIfAborted()
      await handler(input, workdir, controller.signal, res, req, isDemo)
    } catch (error) {
      if (!controller.signal.aborted && !res.headersSent) res.status(error.status || 500).json({ error: error.message })
    } finally {
      try {
        if (workdir) await rm(workdir, { recursive: true, force: true })
      } finally {
        busy = false
      }
    }
  }
  router.get('/api/demo/audio', (_req, res) => res.sendFile(demoFile))
  router.post('/api/analyze', allowLocal, readAudio, processAudio(async (input, workdir, signal, res, req, isDemo) => {
    const includeKey = req.query.key === '1'
    const includeBeats = req.query.beats === '1'
    const cached = isDemo && !includeKey && !includeBeats
    const result = cached && demoAnalysis ? demoAnalysis : await detectChords(input, workdir, signal, { includeKey, includeBeats })
    if (cached) demoAnalysis = result
    res.json(result)
  }))
  router.post('/api/isolate-guitar', allowLocal, readAudio, processAudio(isolateGuitar))
  router.post('/api/drafts', allowLocal, express.json({ limit: '2mb' }), editDraft)
  router.get('/api/recordings', allowLocal, async (_req, res) => {
    try {
      res.json(await listRecordings(recordingsDir))
    } catch (error) {
      console.error(error)
      res.status(500).json({ error: 'Could not read the Flamenco Recordings folder.' })
    }
  })
  router.get('/api/recordings/charts', allowLocal, async (req, res) => {
    const file = await recordingFile(recordingsDir, req.query.path)
    if (!file) return res.status(404).json({ error: 'Recording not found.' })
    const info = await stat(file.path)
    const id = JSON.stringify([file.name, info.size, file.modified])
    if (id !== req.query.id) return res.status(409).json({ error: 'The recording changed. Refresh the list and try again.' })
    const charts = readExistingDrafts(id, file.name)
    const demo = req.query.path === 'Tangos_general_1st.m4a'
    if (demo && charts.Analysis === undefined) {
      const fallback = readExistingDrafts('tangos-first', file.name, true)
      if (fallback.Analysis !== undefined) charts.Analysis = fallback.Analysis
    }
    res.json({ charts, demo })
  })
  router.get('/api/recordings/audio', allowLocal, async (req, res, next) => {
    const file = await recordingFile(recordingsDir, req.query.path)
    if (!file) return res.status(404).json({ error: 'This recording is no longer available.' })
    return res.set('X-Maestro-File-Mtime', String(file.modified)).sendFile(file.path, error => {
      if (error) next(error)
    })
  })
  router.post('/api/recordings', allowLocal, readAudio, async (req, res) => {
    const wave = req.body
    if (!Buffer.isBuffer(wave) || wave.length <= 44 || wave.toString('ascii', 0, 4) !== 'RIFF'
      || wave.toString('ascii', 8, 12) !== 'WAVE' || wave.toString('ascii', 36, 40) !== 'data'
      || wave.readUInt32LE(40) !== wave.length - 44) {
      return res.status(422).json({ error: 'Maestro did not receive a complete WAV recording.' })
    }
    let stem
    try {
      const requested = decodeURIComponent(req.get('X-Maestro-Recording-Name') || '')
      const sanitized = requested.trim().replace(/\.wav$/i, '').replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '-').replace(/^\.+/, '').trim()
      stem = Array.from(sanitized).slice(0, 60).join('') || 'Recording'
    } catch {
      return res.status(400).json({ error: 'Choose a valid recording name.' })
    }
    try {
      res.status(201).json(await saveRecording(stem, wave))
    } catch (error) {
      console.error(error)
      res.status(500).json({ error: 'Could not save to the Recordings folder. Check folder permissions and available space, then try again.' })
    }
  })
  router.use((error, _req, res, next) => {
    if (error.status === 413) return res.status(413).json({ error: 'Choose an audio file under 100 MB.' })
    next(error)
  })
  return router
}
