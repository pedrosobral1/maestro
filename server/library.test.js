import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { S3Client } from '@aws-sdk/client-s3'
import { PGlite } from '@electric-sql/pglite'
import express from 'express'
import pg from 'pg'
import { createAccounts } from './accounts.js'
import { createLibrary } from './library.js'

test('hosted library keeps each account’s files, charts, and Study items private', async t => {
  const postgres = await PGlite.create('memory://')
  const query = postgres.query.bind(postgres)
  // Requests run serially against one embedded PostgreSQL connection.
  const database = { query, connect: async () => ({ query, release() {} }) }
  let server
  let storage
  t.after(async () => {
    try {
      if (server?.listening) await new Promise(resolve => server.close(resolve))
    } finally {
      storage?.destroy()
      await postgres.close()
    }
  })
  await postgres.exec(await readFile(new URL('./library-schema.sql', import.meta.url), 'utf8'))

  const alice = 'fixture-alice'
  const bob = 'fixture-bob'
  const recordingA = randomUUID()
  const recordingB = randomUUID()
  const attachmentA = randomUUID()
  const pendingA = randomUUID()
  const studyId = randomUUID()
  const sha256 = createHash('sha256').update('a').digest('base64')
  await database.query(`
    INSERT INTO maestro_library_files (id, owner, kind, name, content_type, bytes, sha256, source_key, ready)
    VALUES ($1, $5, 'recording', 'Alice.wav', 'audio/wav', 1, $7, '', true),
           ($2, $6, 'recording', 'Bob.wav', 'audio/wav', 1, $7, '', true),
           ($3, $5, 'attachment', 'Alice.txt', 'text/plain', 1, $7, '', true),
           ($4, $5, 'recording', 'Pending.wav', 'audio/wav', 1, $7, 'pending-fixture', false)
  `, [recordingA, recordingB, attachmentA, pendingA, alice, bob, sha256])
  await database.query(`
    INSERT INTO maestro_library_charts (file_id, lane, revision, chart, settings)
    VALUES ($1, 'Recording', 1, 'Alice chart', '{}')
  `, [recordingA])
  await database.query('INSERT INTO maestro_library_study (owner, id, entry) VALUES ($1, $2, $3)', [
    alice, studyId, { id: studyId, title: 'Alice study' },
  ])

  storage = new S3Client({
    region: 'us-east-1', endpoint: 'https://storage.example.invalid', forcePathStyle: true,
    credentials: { accessKeyId: 'fixture', secretAccessKey: 'fixture' },
  })
  storage.send = () => assert.fail('This test must never contact object storage')
  const app = express()
  const origin = 'https://maestro.example.invalid'
  let submissions = 0
  let deviceUploads = 0
  const temporary = 'https://storage.googleapis.com/moises/fixture-audio'
  const analysis = { detector: 'Moises', events: [{ id: '0', time: 0, label: 'E' }], key: null, beatGrid: null }
  app.use('/api/library', createLibrary({
    database, storage, bucket: 'fixture-library',
    storageQuotaBytes: 5,
    analysis: {
      origin,
      limits: { perAccount: 3, total: 20 },
      provider: {
        async upload(audio, contentType) {
          assert.equal(contentType, 'audio/wav')
          assert.equal(audio.toString(), 'fixture audio')
          deviceUploads++
          return temporary
        },
        async submit(url) {
          if (url !== temporary) assert.equal(new URL(url).pathname, '/fixture-library/files/' + recordingA)
          submissions++
          return 'fixture-job'
        },
        async status(id) {
          assert.equal(id, 'fixture-job')
          return { status: 'SUCCEEDED', result: analysis }
        },
      },
    },
    authenticate: async token => {
      if (token !== alice && token !== bob) throw new Error('Invalid test token')
      return token
    },
  }))
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/api/library`
  const request = (path, token, options = {}) => fetch(base + path, {
    ...options,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  })
  const save = payload => ({ method: 'PUT', body: JSON.stringify(payload) })

  await t.test('analysis checks ownership and origin, submits once and returns the cached chord result', async () => {
    const path = `/files/${recordingA}/analysis`
    const start = { method: 'POST', headers: { Origin: origin } }
    assert.equal((await request(path, null, start)).status, 401)
    assert.equal((await request(path, bob, start)).status, 404)
    assert.equal((await request(path, alice, { method: 'POST' })).status, 403)
    assert.equal((await request(`/files/${pendingA}/analysis`, alice, start)).status, 404)
    assert.equal((await request(`/files/${attachmentA}/analysis`, alice, start)).status, 404)
    assert.deepEqual(await (await request(path, alice)).json(), { status: 'idle' })
    assert.equal((await request(path, alice, start)).status, 202)
    assert.equal((await request(path, alice, start)).status, 202)
    assert.equal((await request(path, bob)).status, 404)
    await query("UPDATE maestro_analysis_jobs SET created_at = now() - interval '31 minutes' WHERE file_id = $1", [recordingA])
    const completed = { status: 'complete', analysis }
    assert.deepEqual(await (await request(path, alice)).json(), completed)
    assert.deepEqual(await (await request(path, alice, start)).json(), completed)
    assert.equal(submissions, 1)
  })

  await t.test('device analysis uploads only on request, scopes results to the account, and shares the job quota', async () => {
    const path = `/device-recordings/${randomUUID()}/analysis`
    const start = { method: 'POST', headers: { Origin: origin, 'Content-Type': 'audio/wav' }, body: Buffer.from('fixture audio') }
    assert.deepEqual(await (await request(path, alice)).json(), { status: 'idle' })
    assert.equal(deviceUploads, 0)
    assert.equal((await request(path, null, start)).status, 401)
    assert.equal((await request(path, alice, { ...start, headers: { ...start.headers, Origin: 'https://elsewhere.invalid' } })).status, 403)
    assert.equal((await request(path, alice, { ...start, headers: { ...start.headers, 'Content-Type': 'text/plain' } })).status, 415)
    assert.equal((await request(path, alice, start)).status, 202)
    assert.equal((await request(path, alice, start)).status, 202)
    assert.deepEqual(await (await request(path, bob)).json(), { status: 'idle' })
    assert.deepEqual(await (await request(path, alice)).json(), { status: 'complete', analysis })
    assert.deepEqual(await (await request(path, alice, start)).json(), { status: 'complete', analysis })
    assert.equal(deviceUploads, 1)
    assert.equal((await request(`/device-recordings/${randomUUID()}/analysis`, alice, start)).status, 202)
    assert.equal((await request(`/device-recordings/${randomUUID()}/analysis`, alice, start)).status, 429)
    assert.equal(deviceUploads, 2)
    assert.equal((await query('SELECT count(*)::int AS count FROM maestro_library_files')).rows[0].count, 4)
  })

  await t.test('requires authentication and lists only the signed-in account’s ready files', async () => {
    for (const token of [null, 'invalid']) {
      const response = await request('/files', token)
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      await response.json()
    }
    for (const [owner, ids] of [[alice, [recordingA, attachmentA]], [bob, [recordingB]]]) {
      const response = await request('/files', owner)
      assert.equal(response.status, 200)
      assert.deepEqual((await response.json()).map(file => file.id).sort(), ids.sort())
    }
  })

  await t.test('checks stored and reserved bytes before issuing upload links', async () => {
    const reserve = (owner, bytes, sourceKey, kind = 'recording') => request('/files', owner, {
      method: 'POST',
      body: JSON.stringify({ name: 'New take', kind, bytes, sha256, sourceKey, contentType: 'audio/wav' }),
    })
    const first = await reserve(alice, 2, '0'.repeat(64))
    assert.equal(first.status, 201, 'the exact remaining capacity can be reserved')
    const reserved = await first.json()
    assert.ok(reserved.upload)

    const rejected = await reserve(alice, 1, '1'.repeat(64), 'attachment')
    assert.equal(rejected.status, 413)
    assert.deepEqual(await rejected.json(), { error: 'Your Maestro cloud library storage quota has been reached.' })
    const retry = await reserve(alice, 2, '0'.repeat(64))
    assert.equal(retry.status, 201)
    assert.equal((await retry.json()).id, reserved.id)
    const duplicate = await reserve(alice, 1, '')
    assert.equal(duplicate.status, 200)
    assert.deepEqual(await duplicate.json(), { id: recordingA })
    const other = await reserve(bob, 4, '0'.repeat(64))
    assert.equal(other.status, 201)
    await other.json()
    assert.deepEqual((await query(`
      SELECT owner, sum(bytes)::int AS used FROM maestro_library_files GROUP BY owner ORDER BY owner
    `)).rows, [{ owner: alice, used: 5 }, { owner: bob, used: 5 }])

    await query("UPDATE maestro_library_files SET upload_expires_at = now() - interval '1 minute' WHERE id = $1", [reserved.id])
    assert.equal((await request(`/files/${reserved.id}/complete`, alice, { method: 'POST' })).status, 410)

    const previousSend = storage.send
    try {
      storage.send = async command => {
        assert.deepEqual(command.input.Delete.Objects, [{ Key: 'files/' + reserved.id }])
        return { Errors: [{ Code: 'AccessDenied' }] }
      }
      assert.equal((await reserve(alice, 2, '0'.repeat(64))).status, 500)
      assert.equal((await query('SELECT id FROM maestro_library_files WHERE id = $1', [reserved.id])).rows.length, 1)

      storage.send = async command => {
        assert.deepEqual(command.input.Delete.Objects, [{ Key: 'files/' + reserved.id }])
        return {}
      }
      const replacement = await reserve(alice, 2, '0'.repeat(64))
      assert.equal(replacement.status, 201)
      assert.notEqual((await replacement.json()).id, reserved.id)
      assert.equal((await request(`/files/${reserved.id}/complete`, alice, { method: 'POST' })).status, 404)
      assert.equal((await query('SELECT id FROM maestro_library_files WHERE id = $1', [recordingA])).rows.length, 1)
    } finally {
      storage.send = previousSend
    }
  })

  await t.test('issues playback links only for the owner and scopes upload completion', async () => {
    const playback = await request(`/files/${recordingA}/playback`, alice)
    assert.equal(playback.status, 200)
    assert.equal(new URL((await playback.json()).url).pathname, `/fixture-library/files/${recordingA}`)
    for (const [path, method] of [[`/files/${recordingA}/playback`, 'GET'], [`/files/${pendingA}/complete`, 'POST']]) {
      const response = await request(path, bob, { method })
      assert.equal(response.status, 404)
      assert.deepEqual(await response.json(), { error: 'File not found.' })
    }
    const completion = await request(`/files/${recordingA}/complete`, alice, { method: 'POST' })
    assert.equal(completion.status, 200)
    assert.deepEqual(await completion.json(), { id: recordingA })
  })

  await t.test('rejects chart reads and writes across accounts and allows the owner to save', async () => {
    const charts = `/files/${recordingA}/charts`
    const update = save({ revision: 1, chart: 'Edited Alice chart', settings: {} })
    for (const [path, options] of [[charts, {}], [charts + '/Recording', update]]) {
      const response = await request(path, bob, options)
      assert.equal(response.status, 404)
      assert.deepEqual(await response.json(), { error: 'File not found.' })
    }
    const original = await request(charts, alice)
    assert.equal(original.status, 200)
    assert.deepEqual(await original.json(), [{ lane: 'Recording', revision: 1, chart: 'Alice chart', settings: {} }])
    const edited = await request(charts + '/Recording', alice, update)
    assert.equal(edited.status, 200)
    assert.deepEqual(await edited.json(), { lane: 'Recording', revision: 2, chart: 'Edited Alice chart', settings: {} })
  })

  await t.test('keeps Study entries private and restricts attachment references by owner', async () => {
    const bobStudy = await request('/study', bob)
    assert.equal(bobStudy.status, 200)
    assert.deepEqual(await bobStudy.json(), [])
    const path = '/study/' + randomUUID()
    const item = save({ style: 'flamenco', title: 'Study notes', kind: 'file', fileId: attachmentA, createdAt: 0 })
    const rejected = await request(path, bob, item)
    assert.equal(rejected.status, 404)
    assert.deepEqual(await rejected.json(), { error: 'File not found.' })
    const saved = await request(path, alice, item)
    assert.equal(saved.status, 204)
    const aliceStudy = await request('/study', alice)
    assert.equal(aliceStudy.status, 200)
    assert.deepEqual((await aliceStudy.json()).map(entry => entry.title).sort(), ['Alice study', 'Study notes'])
  })

  await t.test('persists Study task completion updates for the owner only', async () => {
    const taskId = randomUUID()
    const path = '/study/' + taskId
    const task = { id: taskId, style: 'flamenco', title: 'Practice compás', createdAt: 1, kind: 'task', done: false }
    assert.equal((await request(path, alice, save(task))).status, 204)
    assert.equal((await request(path, alice, save({ ...task, done: true }))).status, 204)
    const aliceItems = await (await request('/study', alice)).json()
    assert.equal(aliceItems.find(entry => entry.id === taskId)?.done, true)
    const bobItems = await (await request('/study', bob)).json()
    assert.equal(bobItems.some(entry => entry.id === taskId), false)
  })
})

test('a newly invited account can open the library, analyze device audio and sign out', async t => {
  const postgres = await PGlite.create('memory://')
  let server
  t.after(async () => {
    try {
      if (server?.listening) await new Promise(resolve => server.close(resolve))
    } finally {
      await postgres.close()
    }
  })
  await postgres.exec(await readFile(new URL('./library-schema.sql', import.meta.url), 'utf8'))
  const origin = 'https://maestro.example.invalid'
  const accounts = createAccounts({
    database: postgres, origin, allowedEmails: new Set(['invited@example.invalid']),
    authorize: async parameters => 'https://id.example.invalid/authorize?' + new URLSearchParams(parameters),
    exchange: async (callback, { nonce, verifier }) => {
      assert.ok(nonce)
      assert.ok(verifier)
      const code = callback.searchParams.get('code')
      return {
        sub: 'invited-user', email_verified: code !== 'unverified',
        email: code === 'uninvited' ? 'other@example.invalid' : 'invited@example.invalid',
      }
    },
  })
  const app = express()
  const analysisPath = '/api/library/device-recordings/' + randomUUID() + '/analysis'
  const audio = Buffer.from('synthetic-device-audio')
  const estimate = { detector: 'Moises', events: [{ id: '0', time: 0, label: 'E' }], key: null, beatGrid: null }
  app.use('/api/account', accounts.router)
  app.use('/api/library', createLibrary({
    database: { query: postgres.query.bind(postgres),
      connect: async () => ({ query: postgres.query.bind(postgres), release() {} }) },
    authenticateSession: accounts.authenticateSession,
    authenticate: () => assert.fail('Hosted account sessions must be the only sign-in method'),
    analysis: {
      origin,
      limits: { perAccount: 3, total: 20 },
      provider: {
        async upload(body, type) {
          assert.deepEqual(body, audio)
          assert.equal(type, 'audio/wav')
          return 'https://storage.example.invalid/device-fixture'
        },
        async submit(url) {
          assert.equal(url, 'https://storage.example.invalid/device-fixture')
          return 'invited-account-job'
        },
        async status(id) {
          assert.equal(id, 'invited-account-job')
          return { status: 'SUCCEEDED', result: estimate }
        },
      },
    },
  }))
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const request = (path, options) => fetch('http://127.0.0.1:' + server.address().port + path, {
    redirect: 'manual', ...options,
  })
  const begin = async () => {
    const response = await request('/api/account/login')
    assert.equal(response.status, 303)
    const redirect = new URL(response.headers.get('location'))
    assert.equal(redirect.searchParams.get('redirect_uri'), origin + '/api/account/callback')
    assert.equal(redirect.searchParams.get('code_challenge_method'), 'S256')
    const sealed = response.headers.getSetCookie().find(value => value.startsWith('__Host-maestro-login='))
    assert.match(sealed, /; HttpOnly; Secure; SameSite=Lax/)
    return { state: redirect.searchParams.get('state'), cookie: sealed.split(';')[0] }
  }
  const finish = (code, state, cookie) => request('/api/account/callback?' + new URLSearchParams({ code, state }), {
    headers: { Cookie: cookie },
  })

  const withoutSession = await request('/api/library/files', { headers: { Authorization: 'Bearer fixture' } })
  assert.equal(withoutSession.status, 401)
  await withoutSession.json()
  for (const [code, outcome] of [['uninvited', 'invite'], ['unverified', 'invite'], ['wrong-state', 'failed']]) {
    const attempt = await begin()
    const response = await finish(code, code === 'wrong-state' ? 'other-state' : attempt.state, attempt.cookie)
    assert.equal(response.headers.get('location'), '/?signin=' + outcome + '#library')
    assert.ok(response.headers.getSetCookie().every(value => !value.startsWith('__Host-maestro-session=')))
  }

  const attempt = await begin()
  const approved = await finish('invited', attempt.state, attempt.cookie)
  assert.equal(approved.headers.get('location'), '/#library')
  const session = approved.headers.getSetCookie().find(value => value.startsWith('__Host-maestro-session='))
  assert.match(session, /; HttpOnly; Secure; SameSite=Lax/)
  const Cookie = session.split(';')[0]
  const reopen = await request('/api/library/files', { headers: { Cookie } })
  assert.equal(reopen.status, 200)
  assert.deepEqual(await reopen.json(), [])

  const start = await request(analysisPath, { method: 'POST', headers: { Cookie, Origin: origin, 'Content-Type': 'audio/wav' }, body: audio })
  assert.equal(start.status, 202)
  assert.deepEqual(await start.json(), { status: 'pending' })
  const result = await request(analysisPath, { headers: { Cookie } })
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { status: 'complete', analysis: estimate })
  assert.deepEqual(await (await request('/api/library/files', { headers: { Cookie } })).json(), [])

  const cannotWrite = await request('/api/library/files', { method: 'POST', headers: { Cookie } })
  assert.equal(cannotWrite.status, 403)
  await cannotWrite.json()
  const signOut = await request('/api/account/logout', { method: 'POST', headers: { Cookie, Origin: origin } })
  assert.equal(signOut.status, 204)
  const afterLogout = await request('/api/library/files', { headers: { Cookie } })
  assert.equal(afterLogout.status, 401)
  await afterLogout.json()
  assert.equal((await request(analysisPath, { headers: { Cookie } })).status, 401)
})

test('each account has its own request budget', async t => {
  const database = { query: async () => ({ rows: [] }) }
  const app = express()
  app.use('/api/library', createLibrary({
    database, storage: null, bucket: 'fixture', rateLimit: { limit: 3, windowMs: 60_000 },
    authenticate: async token => token,
  }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const get = owner => fetch(`http://127.0.0.1:${server.address().port}/api/library/files`, {
    headers: { Authorization: 'Bearer ' + owner },
  })
  for (let index = 0; index < 3; index++) assert.equal((await get('alice')).status, 200)
  const limited = await get('alice')
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  assert.equal((await get('bob')).status, 200, 'another account is not affected')
})

test('simultaneous uploads on separate PostgreSQL connections cannot oversubscribe an account', {
  skip: !process.env.MAESTRO_TEST_POSTGRES_URL, timeout: 15_000,
}, async t => {
  // Use only an isolated test database. Put fixtures in a uniquely named schema.
  const { MAESTRO_TEST_POSTGRES_URL: connectionString } = process.env
  const schema = 'quota_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Pool({ connectionString })
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema, max: 2 })
  const storage = new S3Client({
    region: 'us-east-1', endpoint: 'https://storage.example.invalid', forcePathStyle: true,
    credentials: { accessKeyId: 'fixture', secretAccessKey: 'fixture' },
  })
  storage.send = () => assert.fail('The concurrency test must never contact object storage')
  let server
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    storage.destroy()
    await pool.end()
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
    await admin.end()
  })
  await admin.query('CREATE SCHEMA ' + schema)
  const ddl = await readFile(new URL('./library-schema.sql', import.meta.url), 'utf8')
  await pool.query(ddl)
  await pool.query(ddl)
  const connections = new Set()
  const { promise: bothConnected, resolve } = Promise.withResolvers()
  const app = express()
  app.use('/api/library', createLibrary({
    database: {
      async connect() {
        const client = await pool.connect()
        connections.add(client.processID)
        if (connections.size === 2) resolve()
        await bothConnected
        return client
      },
    },
    storage, bucket: 'fixture', storageQuotaBytes: 10, authenticate: async token => token,
  }))
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const upload = name => fetch(`http://127.0.0.1:${server.address().port}/api/library/files`, {
    method: 'POST', headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name, kind: 'recording', contentType: 'audio/wav', bytes: 6,
      sha256: createHash('sha256').update(name).digest('base64'),
    }),
    signal: AbortSignal.timeout(10_000),
  })
  const responses = await Promise.all([upload('first.wav'), upload('second.wav')])
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 413])
  assert.equal(connections.size, 2)
  assert.deepEqual((await pool.query('SELECT count(*)::int AS files, sum(bytes)::int AS bytes FROM maestro_library_files')).rows,
    [{ files: 1, bytes: 6 }])
})

test('all hosted analysis routes share the library request budget before accessing PostgreSQL', async t => {
  let queries = 0
  const database = { query: async () => { queries++; return { rows: [] } } }
  const origin = 'https://maestro.example.invalid'
  const app = express()
  app.use('/api/library', createLibrary({
    database, storage: null, bucket: 'fixture', rateLimit: { limit: 1, windowMs: 60_000 },
    analysis: { origin, provider: {} },
    authenticate: async token => token,
  }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}/api/library`
  const request = (path, owner, { headers, ...options } = {}) => fetch(base + path, {
    ...options,
    headers: { Authorization: 'Bearer ' + owner, Origin: origin, ...headers },
  })
  const file = `/files/${randomUUID()}/analysis`
  const device = `/device-recordings/${randomUUID()}/analysis`
  assert.equal((await request('/files', 'alice')).status, 200)
  assert.equal(queries, 1)

  const cases = [
    [file, { method: 'GET' }],
    [file, { method: 'POST' }],
    [device, { method: 'GET' }],
    [device, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: Buffer.from('audio fixture') }],
  ]
  for (const [path, options] of cases) {
    const response = await request(path, 'alice', options)
    assert.equal(response.status, 429, `${options.method} ${path}`)
    assert.ok(Number(response.headers.get('retry-after')) > 0)
    await response.json()
  }
  assert.equal(queries, 1)
  assert.deepEqual(await (await request(device, 'bob')).json(), { status: 'idle' })
  assert.equal(queries, 2)
})
