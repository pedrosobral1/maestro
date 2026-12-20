// Harmony analysis provider for the hosted library's job flow (library-analysis.js), backed by the
// sandboxed analyser (server/analyzer.js) on a Unix socket. It has the same shape as the Music AI
// provider: upload(), submit() and status().
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'

const maxBytes = 20 * 1024 * 1024
const keep = 30 * 60_000

function analyze(socketPath, audio) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: '/analyze', method: 'POST', headers: {
      'Content-Type': 'application/octet-stream', 'Content-Length': audio.length,
    }, timeout: 6 * 60_000 }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        let body
        try { body = JSON.parse(Buffer.concat(chunks).toString()) } catch { body = {} }
        resolve({ status: res.statusCode, body })
      })
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('Analyser timed out.')))
    req.on('error', reject)
    req.end(audio)
  })
}

async function download(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error('Could not read the recording.')
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Recording is too large.')
  const audio = Buffer.from(await response.arrayBuffer())
  if (audio.length > maxBytes) throw new Error('Recording is too large.')
  return audio
}

export function createLocalAnalyzer({ socket, fetchAudio = download }) {
  const uploads = new Map()
  const jobs = new Map()
  function forget(map, id) { setTimeout(() => map.delete(id), keep).unref() }

  return {
    // Device recordings: keep the bytes in memory until submit() picks them up.
    async upload(audio) {
      const id = 'upload:' + randomUUID()
      uploads.set(id, audio)
      forget(uploads, id)
      return id
    },
    // Cloud recordings arrive as a five-minute signed link from our own bucket.
    async submit(audioUrl) {
      const audio = uploads.get(audioUrl) ?? await fetchAudio(audioUrl)
      uploads.delete(audioUrl)
      const id = randomUUID()
      jobs.set(id, { status: 'RUNNING' })
      forget(jobs, id)
      analyze(socket, audio).then(({ status, body }) => {
        jobs.set(id, status === 200 ? { status: 'SUCCEEDED', result: body }
          : { status: 'FAILED', error: status < 500 || status === 503 || status === 504 ? body.error : undefined })
      }, error => {
        console.error(error)
        jobs.set(id, { status: 'FAILED' })
      })
      return id
    },
    // A job unknown here (for example after a restart) has failed; the user can start it again.
    async status(id) {
      return jobs.get(id) ?? { status: 'FAILED', error: 'The analysis was interrupted. Try again.' }
    },
  }
}
