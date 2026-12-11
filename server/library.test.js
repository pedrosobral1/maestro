import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { S3Client } from '@aws-sdk/client-s3'
import { PGlite } from '@electric-sql/pglite'
import express from 'express'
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
  app.use('/api/library', createLibrary({
    database, storage, bucket: 'fixture-library',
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
    },
  })
  const save = payload => ({ method: 'PUT', body: JSON.stringify(payload) })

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

test('invite-only sign-in opens the hosted library and sign-out revokes the session', async t => {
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
  app.use('/api/account', accounts.router)
  app.use('/api/library', createLibrary({
    database: postgres, authenticateSession: accounts.authenticateSession,
    authenticate: () => assert.fail('Hosted account sessions must be the only sign-in method'),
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

  const cannotWrite = await request('/api/library/files', { method: 'POST', headers: { Cookie } })
  assert.equal(cannotWrite.status, 403)
  await cannotWrite.json()
  const signOut = await request('/api/account/logout', { method: 'POST', headers: { Cookie, Origin: origin } })
  assert.equal(signOut.status, 204)
  const afterLogout = await request('/api/library/files', { headers: { Cookie } })
  assert.equal(afterLogout.status, 401)
  await afterLogout.json()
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
