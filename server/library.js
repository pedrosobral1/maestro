import { createHash, randomUUID } from 'node:crypto'
import express from 'express'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import pg from 'pg'
import { CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { createMoises } from './moises.js'
import { createLocalAnalyzer } from './analyzer-client.js'
import { mountLibraryAnalysis } from './library-analysis.js'

const limit = 100 * 1024 * 1024
const defaultStorageQuota = 1024 ** 3
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const mime = /^[\w.+-]+\/[\w.+-]+$/
const checksum = /^[A-Za-z0-9+/]{43}=$/
const lanes = ['Recording', 'Analysis']
const styles = ['flamenco', 'cumbia', 'gipsy-jazz', 'brazilian']
const defaultNotebooks = [
  { id: 'flamenco', name: 'Flamenco' },
  { id: 'cumbia', name: 'Cumbia' },
  { id: 'gipsy-jazz', name: 'Gipsy Jazz' },
  { id: 'brazilian', name: 'Brazilian' },
]

function reject(status, message) {
  throw Object.assign(new Error(message), { status })
}

async function transaction(database, run) {
  const client = await database.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const result = await run(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

function validLink(value) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

function settingsObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

export function configuredLibrary(env = process.env, { database, authenticateSession } = {}) {
  const { MAESTRO_DATABASE_URL, MAESTRO_BUCKET, MAESTRO_OIDC_ISSUER, MAESTRO_OIDC_AUDIENCE, MAESTRO_OIDC_JWKS_URL } = env
  const config = authenticateSession ? [MAESTRO_DATABASE_URL, MAESTRO_BUCKET]
    : [MAESTRO_DATABASE_URL, MAESTRO_BUCKET, MAESTRO_OIDC_ISSUER, MAESTRO_OIDC_AUDIENCE, MAESTRO_OIDC_JWKS_URL]
  if (!config.some(Boolean)) return null
  if (config.some(value => !value)) throw new Error('Configure all Maestro online library settings for the selected sign-in mode.')
  const jwks = authenticateSession ? null : createRemoteJWKSet(new URL(MAESTRO_OIDC_JWKS_URL))
  // Hosted harmony analysis: the same Chordino analyser as local Maestro, through the sandboxed
  // service on MAESTRO_ANALYZER_SOCKET. Music AI is used only if configured instead.
  const provider = !authenticateSession ? null
    : env.MAESTRO_ANALYZER_SOCKET ? createLocalAnalyzer({ socket: env.MAESTRO_ANALYZER_SOCKET })
    : env.MAESTRO_MOISES_API_KEY && env.MAESTRO_MOISES_WORKFLOW ? createMoises({
      apiKey: env.MAESTRO_MOISES_API_KEY, workflow: env.MAESTRO_MOISES_WORKFLOW,
      input: env.MAESTRO_MOISES_INPUT, outputOrigin: env.MAESTRO_MOISES_OUTPUT_ORIGIN,
    }) : null
  const analysis = provider ? { origin: new URL(env.MAESTRO_PUBLIC_ORIGIN).origin, provider } : undefined
  return createLibrary({
    database: database ?? new pg.Pool({ connectionString: MAESTRO_DATABASE_URL }),
    storage: new S3Client({ region: env.AWS_REGION || 'us-east-1', endpoint: env.MAESTRO_S3_ENDPOINT || undefined,
      forcePathStyle: Boolean(env.MAESTRO_S3_ENDPOINT), requestChecksumCalculation: 'WHEN_REQUIRED' }),
    bucket: MAESTRO_BUCKET,
    storageQuotaBytes: Number(env.MAESTRO_STORAGE_QUOTA_BYTES ?? defaultStorageQuota),
    authenticateSession,
    analysis,
    async authenticate(token) {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: MAESTRO_OIDC_ISSUER, audience: MAESTRO_OIDC_AUDIENCE, requiredClaims: ['sub', 'exp'],
        algorithms: ['RS256', 'ES256', 'EdDSA'],
      })
      return payload.sub
    },
  })
}

// Each account gets a request budget per minute, so one session (or a stolen one) cannot hammer the
// database or mint signed links without limit. Cloudflare only rate-limits the sign-in routes.
function ownerRateLimit({ limit, windowMs }) {
  let windowStart = Date.now()
  let counts = new Map()
  return (req, res, next) => {
    const now = Date.now()
    if (now - windowStart >= windowMs) {
      windowStart = now
      counts = new Map()
    }
    const count = (counts.get(req.owner) ?? 0) + 1
    counts.set(req.owner, count)
    if (count <= limit) return next()
    res.set('Retry-After', String(Math.ceil((windowStart + windowMs - now) / 1000)))
    res.status(429).json({ error: 'Too many library requests. Wait a minute and try again.' })
  }
}

export function createLibrary({ database, storage, bucket, authenticate, authenticateSession, analysis,
  storageQuotaBytes = defaultStorageQuota, rateLimit = { limit: 300, windowMs: 60_000 } }) {
  if (!Number.isSafeInteger(storageQuotaBytes) || storageQuotaBytes < 1) {
    throw new Error('MAESTRO_STORAGE_QUOTA_BYTES must be a positive integer.')
  }
  const router = express.Router()
  const staging = id => 'staging/' + id
  const final = id => 'files/' + id
  const signing = { expiresIn: 300 }
  const lookup = async (owner, id, db = database, lock = false) => {
    if (!uuid.test(id)) reject(404, 'File not found.')
    const { rows: [file] } = await db.query(
      'SELECT * FROM maestro_library_files WHERE owner = $1 AND id = $2' + (lock ? ' FOR UPDATE' : ''), [owner, id])
    if (!file) reject(404, 'File not found.')
    return file
  }

  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (authenticateSession) {
      req.owner = await authenticateSession(req, res)
      if (res.headersSent) return
      if (!req.owner) return res.status(401).json({ error: 'Sign in to your Maestro library.' })
    } else {
      const match = /^Bearer (\S+)$/i.exec(req.get('Authorization') || '')
      try {
        if (match) req.owner = await authenticate(match[1])
      } catch {
        return res.status(401).json({ error: 'Your library session has expired or is invalid.' })
      }
      if (!req.owner) return res.status(401).json({ error: 'A library access token is required.' })
    }
    next()
  })
  router.use(ownerRateLimit(rateLimit))

  if (analysis) mountLibraryAnalysis(router, {
    database, lookup, ...analysis,
    signAudio: id => getSignedUrl(storage, new GetObjectCommand({ Bucket: bucket, Key: final(id) }), signing),
  })
  router.use(express.json({ limit: '2mb' }))

  router.get('/files', async (req, res) => {
    const { rows } = await database.query(
      'SELECT id, kind, name, content_type, bytes FROM maestro_library_files WHERE owner = $1 AND ready ORDER BY created_at DESC, id LIMIT 1000',
      [req.owner])
    res.json(rows)
  })

  router.post('/files', async (req, res) => {
    const { name, kind, contentType, bytes, sha256, sourceKey = '' } = req.body ?? {}
    if (typeof name !== 'string' || !name.trim() || name.length > 255 || !['recording', 'attachment'].includes(kind)
      || typeof contentType !== 'string' || !mime.test(contentType) || contentType.length > 100
      || (kind === 'recording' && !contentType.startsWith('audio/'))
      || typeof sourceKey !== 'string' || (sourceKey !== '' && !/^[0-9a-f]{64}$/.test(sourceKey))
      || !Number.isInteger(bytes) || bytes < 1 || bytes > limit || typeof sha256 !== 'string' || !checksum.test(sha256)) {
      reject(400, 'Choose a supported file under 100 MB.')
    }
    const file = await transaction(database, async client => {
      // Take the account lock before reading usage so a waiting request sees the previous reservation.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('maestro-storage:' || $1, 0))", [req.owner])
      const { rows: abandoned } = await client.query(`
        SELECT id FROM maestro_library_files WHERE owner = $1 AND NOT ready AND upload_expires_at <= now()
        ORDER BY upload_expires_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
      `, [req.owner])
      if (abandoned.length) {
        const ids = abandoned.map(({ id }) => id)
        // A crash between copying and committing can leave a final object. Remove it before releasing capacity.
        // Staging keys are unique and the bucket lifecycle removes any late PUT to an abandoned key.
        const { Errors } = await storage.send(new DeleteObjectsCommand({
          Bucket: bucket, Delete: { Objects: ids.map(id => ({ Key: final(id) })), Quiet: true },
        }), { abortSignal: AbortSignal.timeout(10_000) })
        if (Errors?.length) throw new Error('Could not clear abandoned Maestro uploads.')
        await client.query('DELETE FROM maestro_library_files WHERE owner = $1 AND id = ANY($2::uuid[])', [req.owner, ids])
      }
      const { rows: [existing] } = await client.query(`
        SELECT * FROM maestro_library_files WHERE owner = $1 AND kind = $2 AND sha256 = $3 AND source_key = $4 FOR UPDATE
      `, [req.owner, kind, sha256, sourceKey])
      if (existing) {
        if (!existing.ready) {
          await client.query("UPDATE maestro_library_files SET upload_expires_at = now() + interval '1 hour' WHERE id = $1",
            [existing.id])
        }
        return existing
      }
      const { rows: [{ used }] } = await client.query(
        'SELECT COALESCE(SUM(bytes), 0) AS used FROM maestro_library_files WHERE owner = $1', [req.owner])
      if (BigInt(used) + BigInt(bytes) > BigInt(storageQuotaBytes)) return null
      const { rows: [reserved] } = await client.query(`
        INSERT INTO maestro_library_files (id, owner, kind, name, content_type, bytes, sha256, source_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
      `, [randomUUID(), req.owner, kind, name.trim(), contentType, bytes, sha256, sourceKey])
      return reserved
    })
    if (!file) reject(413, 'Your Maestro cloud library storage quota has been reached.')
    if (file.ready) return res.json({ id: file.id })
    const uploadHeaders = { 'content-type': file.content_type, 'x-amz-checksum-sha256': file.sha256 }
    const upload = await getSignedUrl(storage, new PutObjectCommand({
      Bucket: bucket, Key: staging(file.id), ContentType: file.content_type,
      ContentLength: file.bytes, ChecksumSHA256: file.sha256,
    }), { ...signing, signableHeaders: new Set(['content-type', 'content-length']),
      unhoistableHeaders: new Set(['x-amz-checksum-sha256']) })
    res.status(201).json({ id: file.id, upload, uploadHeaders })
  })

  router.post('/files/:id/complete', async (req, res) => {
    const id = await transaction(database, async client => {
      const file = await lookup(req.owner, req.params.id, client, true)
      if (file.ready) return file.id
      const { rows: [{ active }] } = await client.query(
        // Leave time for a timed-out storage copy to settle before the reservation is reclaimed.
        "SELECT upload_expires_at > clock_timestamp() + interval '5 minutes' AS active FROM maestro_library_files WHERE id = $1", [file.id])
      if (!active) reject(410, 'This upload reservation expired. Start the upload again.')
      const options = { abortSignal: AbortSignal.timeout(30_000) }
      let uploaded
      try {
        uploaded = await storage.send(new HeadObjectCommand({ Bucket: bucket, Key: staging(file.id), ChecksumMode: 'ENABLED' }), options)
      } catch (error) {
        if (error.$metadata?.httpStatusCode !== 404) throw error
        reject(409, 'Upload the file before completing it.')
      }
      if (!uploaded.ETag || uploaded.ContentLength !== file.bytes || uploaded.ContentType !== file.content_type) {
        reject(409, 'The uploaded file does not match the selected file.')
      }
      let sha256 = uploaded.ChecksumSHA256
      if (!sha256) {
        const { Body } = await storage.send(new GetObjectCommand({
          Bucket: bucket, Key: staging(file.id), IfMatch: uploaded.ETag,
        }), options)
        const hash = createHash('sha256')
        let remaining = file.bytes
        for await (const chunk of Body) {
          remaining -= chunk.length
          if (remaining < 0) reject(409, 'The uploaded file exceeds the selected size.')
          hash.update(chunk)
        }
        sha256 = hash.digest('base64')
      }
      if (sha256 !== file.sha256) reject(409, 'The uploaded file does not match the selected file.')
      await storage.send(new CopyObjectCommand({
        Bucket: bucket, Key: final(file.id), CopySource: bucket + '/' + staging(file.id),
        CopySourceIfMatch: uploaded.ETag,
      }), options)
      await client.query('UPDATE maestro_library_files SET ready = true WHERE id = $1 AND owner = $2', [file.id, req.owner])
      return file.id
    })
    res.json({ id })
  })

  router.get('/files/:id/playback', async (req, res) => {
    const file = await lookup(req.owner, req.params.id)
    if (!file.ready) reject(404, 'File not found.')
    const url = await getSignedUrl(storage, new GetObjectCommand({
      Bucket: bucket, Key: final(file.id),
      ResponseContentType: file.kind === 'recording' ? file.content_type : 'application/octet-stream',
      ResponseContentDisposition: file.kind === 'attachment' ? "attachment; filename*=UTF-8''" + encodeURIComponent(file.name) : undefined,
    }), signing)
    res.json({ url })
  })

  router.get('/files/:id/charts', async (req, res) => {
    const file = await lookup(req.owner, req.params.id)
    if (!file.ready || file.kind !== 'recording') reject(404, 'Recording not found.')
    const { rows } = await database.query(`
      SELECT DISTINCT ON (lane) lane, revision, chart, settings FROM maestro_library_charts
      WHERE file_id = $1 ORDER BY lane, revision DESC
    `, [file.id])
    res.json(rows)
  })

  router.put('/files/:id/charts/:lane', async (req, res) => {
    const { lane } = req.params
    const { revision, chart, settings } = req.body ?? {}
    if (!lanes.includes(lane) || !Number.isInteger(revision) || revision < 0
      || typeof chart !== 'string' || chart.length > 250_000 || !settingsObject(settings)) reject(400, 'Invalid chart.')
    const client = await database.connect()
    try {
      await client.query('BEGIN')
      const file = await lookup(req.owner, req.params.id, client, true)
      if (!file.ready || file.kind !== 'recording') reject(404, 'Recording not found.')
      const { rows: [current] } = await client.query(
        'SELECT revision FROM maestro_library_charts WHERE file_id = $1 AND lane = $2 ORDER BY revision DESC LIMIT 1', [file.id, lane])
      if ((current?.revision ?? 0) !== revision) reject(409, 'Someone saved a newer chart. Reopen it before overwriting.')
      await client.query('INSERT INTO maestro_library_charts (file_id, lane, revision, chart, settings) VALUES ($1, $2, $3, $4, $5)',
        [file.id, lane, revision + 1, chart, settings])
      await client.query('COMMIT')
      res.json({ lane, revision: revision + 1, chart, settings })
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  router.get('/study', async (req, res) => {
    const { rows } = await database.query('SELECT entry FROM maestro_library_study WHERE owner = $1', [req.owner])
    res.json(rows.map(row => row.entry))
  })

  router.get('/study/notebooks', async (req, res) => {
    const { rows } = await database.query(
      'SELECT id, name FROM maestro_library_notebooks WHERE owner = $1 ORDER BY created_at, id', [req.owner])
    res.json([...defaultNotebooks, ...rows])
  })

  router.post('/study/notebooks', async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    if (!name || name.length > 80) reject(400, 'Notebook names must be between 1 and 80 characters.')
    const id = randomUUID()
    try {
      const { rows: [notebook] } = await database.query(
        'INSERT INTO maestro_library_notebooks (owner, id, name) VALUES ($1, $2, $3) RETURNING id, name',
        [req.owner, id, name])
      res.status(201).json(notebook)
    } catch (error) {
      if (error.code === '23505') reject(409, 'A notebook with that name already exists.')
      throw error
    }
  })

  router.put('/study/:id', async (req, res) => {
    const entry = req.body
    const { id } = req.params
    if (!entry || !uuid.test(id) || typeof entry.style !== 'string' || entry.style.length > 80 || typeof entry.title !== 'string'
      || !entry.title.trim() || entry.title.length > 1000 || !Number.isFinite(entry.createdAt)
      || !(entry.kind === 'file' || (entry.kind === 'task' && typeof entry.done === 'boolean')
        || (entry.kind === 'link' && typeof entry.url === 'string' && entry.url.length <= 2048 && validLink(entry.url)))) {
      reject(400, 'Invalid Study item.')
    }
    if (!styles.includes(entry.style)) {
      const { rows: [notebook] } = await database.query(
        'SELECT id FROM maestro_library_notebooks WHERE owner = $1 AND id::text = $2', [req.owner, entry.style])
      if (!notebook) reject(404, 'Study notebook not found.')
    }
    if (entry.kind === 'file') {
      const attachment = await lookup(req.owner, entry.fileId)
      if (attachment.kind !== 'attachment' || !attachment.ready) reject(404, 'Attachment not found.')
    }
    const { style, title, createdAt, kind, fileId, done, url } = entry
    await database.query('INSERT INTO maestro_library_study (owner, id, entry) VALUES ($1, $2, $3) ON CONFLICT (owner, id) DO UPDATE SET entry = EXCLUDED.entry',
      [req.owner, id, { id, style, title, createdAt, kind, fileId, done, url }])
    res.sendStatus(204)
  })

  router.use((error, _req, res, _next) => {
    if (error.status && error.status < 500) return res.status(error.status).json({ error: error.message })
    console.error(error)
    res.status(500).json({ error: 'The private library could not finish this request.' })
  })
  return router
}
