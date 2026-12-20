import { randomUUID } from 'node:crypto'
import express from 'express'

const maxBytes = 20 * 1024 * 1024
const audioType = /^audio\/[a-z0-9.+-]{1,60}$/i
const deviceId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

// Harmony analysis costs server CPU (or provider credit), so each account gets a daily budget and
// the whole site a daily cap.
const defaultLimits = { perAccount: 20, total: 60 }

export function mountLibraryAnalysis(router, { database, lookup, provider, origin, signAudio, limits = defaultLimits }) {
  const path = '/files/:id/analysis'
  const devicePath = '/device-recordings/:id/analysis'
  async function recording(req, device, submitting = false) {
    if (device) {
      if (!deviceId.test(req.params.id)) throw Object.assign(new Error('Invalid recording ID.'), { status: 404 })
      return [null, req.owner, req.params.id]
    }
    const file = await lookup(req.owner, req.params.id)
    if (!file.ready || file.kind !== 'recording') {
      throw Object.assign(new Error('Recording not found.'), { status: 404 })
    }
    if (submitting && file.bytes > maxBytes) {
      throw Object.assign(new Error('Choose a recording under 20 MB for analysis.'), { status: 422 })
    }
    return [file.id, null, null]
  }
  async function latest(source, db = database) {
    const { rows } = await db.query(`
      SELECT * FROM maestro_analysis_jobs WHERE file_id = $1 OR (device_owner = $2 AND device_id = $3)
      ORDER BY created_at DESC, id DESC LIMIT 1
    `, source)
    return rows[0]
  }
  function report(res, job) {
    if (!job) return res.json({ status: 'idle' })
    if (job.result) return res.json({ status: 'complete', analysis: job.result })
    if (job.error) return res.json({ status: 'failed', error: job.error })
    return res.status(202).json({ status: 'pending' })
  }
  function expired(job) {
    return Date.now() - new Date(job.created_at).getTime() > (job.provider_id ? 30 * 60_000 : 60_000)
  }
  async function finish(id, result, error) {
    const { rows } = await database.query(
      'UPDATE maestro_analysis_jobs SET result = $2, error = $3 WHERE id = $1 AND result IS NULL AND error IS NULL RETURNING *',
      [id, result, error])
    return rows[0] ?? (await database.query('SELECT * FROM maestro_analysis_jobs WHERE id = $1', [id])).rows[0]
  }

  function sameOrigin(req, res, next) {
    if (req.get('Origin') !== origin) return res.status(403).json({ error: 'Open Maestro to analyze this recording.' })
    next()
  }
  let receiving = 0
  function acceptAudio(req, res, next) {
    const contentType = req.get('Content-Type') || ''
    if (!deviceId.test(req.params.id)) return res.status(404).json({ error: 'Invalid recording ID.' })
    if (!audioType.test(contentType)) return res.status(415).json({ error: 'Choose a supported audio recording.' })
    if (receiving >= 2) return res.status(429).json({ error: 'Audio uploads are busy. Try again shortly.' })
    receiving++
    const timeout = setTimeout(() => req.destroy(), 60_000)
    req.once('end', () => clearTimeout(timeout))
    const release = () => { receiving--; clearTimeout(timeout) }
    res.once('close', release)
    res.locals.runDeviceAnalysis = async () => {
      res.off('close', release)
      try { await submit(req, res, true) }
      finally { release() }
    }
    next()
  }

  async function submit(req, res, device) {
    const source = await recording(req, device, true)
    if (device && (!Buffer.isBuffer(req.body) || !req.body.length)) {
      return res.status(400).json({ error: 'Choose an audio recording.' })
    }
    const client = await database.connect()
    const id = randomUUID()
    try {
      await client.query('BEGIN')
      await client.query('LOCK TABLE maestro_analysis_jobs IN SHARE ROW EXCLUSIVE MODE')
      const previous = await latest(source, client)
      if (previous?.result || (previous && !previous.error && (previous.provider_id || !expired(previous)))) {
        await client.query('COMMIT')
        return report(res, previous)
      }
      const { rows: [counts] } = await client.query(`
        SELECT count(*)::int AS total, count(*) FILTER (WHERE coalesce(f.owner, j.device_owner) = $1)::int AS own
        FROM maestro_analysis_jobs j LEFT JOIN maestro_library_files f ON f.id = j.file_id
        WHERE j.created_at > now() - interval '24 hours'
      `, [req.owner])
      if (counts.own >= limits.perAccount || counts.total >= limits.total) {
        await client.query('COMMIT')
        return res.status(429).json({ error: 'The harmony analysis limit has been reached. Try again later.' })
      }
      await client.query('INSERT INTO maestro_analysis_jobs (id, file_id, device_owner, device_id) VALUES ($1, $2, $3, $4)', [id, ...source])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }

    try {
      const audioUrl = device ? await provider.upload(req.body, req.get('Content-Type')) : await signAudio(source[0])
      const providerId = await provider.submit(audioUrl)
      await database.query('UPDATE maestro_analysis_jobs SET provider_id = $2 WHERE id = $1', [id, providerId])
      return report(res, {})
    } catch {
      return report(res, await finish(id, null, 'Could not start harmony analysis. Try again later.'))
    }
  }

  async function status(req, res, device) {
    const source = await recording(req, device)
    const job = await latest(source)
    if (!job || job.result || job.error) return report(res, job)
    if (!job.provider_id) {
      return report(res, expired(job) ? await finish(job.id, null, 'Harmony analysis timed out. Try again.') : job)
    }
    const claimed = await database.query(`
      UPDATE maestro_analysis_jobs SET checked_at = now()
      WHERE id = $1 AND result IS NULL AND error IS NULL
        AND (checked_at IS NULL OR checked_at < now() - interval '5 seconds')
      RETURNING id
    `, [job.id])
    if (!claimed.rows.length) return report(res, await latest(source))
    let remote
    try {
      remote = await provider.status(job.provider_id)
    } catch {
      return res.status(502).json({ error: 'Could not read the harmony analysis result. Reopen this recording to check again.' })
    }
    if (remote.status === 'FAILED') return report(res, await finish(job.id, null, remote.error || 'Harmony analysis could not finish for this recording.'))
    if (remote.status === 'SUCCEEDED') return report(res, await finish(job.id, remote.result,
      remote.result ? null : 'No chords were found in this recording.'))
    return report(res, expired(job) ? await finish(job.id, null, 'Harmony analysis timed out. Try again.') : job)
  }

  router.post(path, sameOrigin, (req, res) => submit(req, res, false))
  router.get(path, (req, res) => status(req, res, false))
  router.post(devicePath, sameOrigin, acceptAudio, express.raw({ type: 'audio/*', limit: maxBytes, inflate: false }),
    (_req, res) => res.locals.runDeviceAnalysis())
  router.get(devicePath, (req, res) => status(req, res, true))
}
