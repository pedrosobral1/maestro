import assert from 'node:assert/strict'
import { request } from 'node:http'
import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import express from 'express'

let server
let port
let dataDir
let recordingFile

before(async () => {
  delete process.env.MAESTRO_MODE
  // A data folder that does not exist yet: the local API must create Recordings/ and Charts/.
  dataDir = join(await mkdtemp(join(tmpdir(), 'maestro-data-')), 'new-share')
  process.env.MAESTRO_DATA_DIR = dataDir
  const { createApi } = await import('./api.js')
  ;({ recordingFile } = await import('./recordings.js'))
  const app = express()
  app.use(createApi())
  server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  port = server.address().port
})

after(async () => {
  server.close()
  await rm(join(dataDir, '..'), { recursive: true, force: true })
})

function get(path, host) {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, headers: { Host: host } }, response => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    }).on('error', reject).end()
  })
}

test('the local API answers on loopback host names', async () => {
  assert.equal(await get('/api/workspace', `127.0.0.1:${port}`), 200)
  assert.equal(await get('/api/workspace', `localhost:${port}`), 200)
})

test('the local API refuses other host names (DNS rebinding)', async () => {
  assert.equal(await get('/api/workspace', `attacker.example:${port}`), 403)
  assert.equal(await get('/api/workspace', '127.0.0.1.attacker.example'), 403)
  assert.equal(await get('/api/workspace', 'localhost.attacker.example'), 403)
})

test('recording paths stay inside the Recordings folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'maestro-test-'))
  const outside = await mkdtemp(join(tmpdir(), 'maestro-outside-'))
  try {
    await mkdir(join(root, 'Bulerías'))
    await writeFile(join(root, 'Bulerías', 'take.wav'), 'RIFF')
    await writeFile(join(outside, 'secret.wav'), 'RIFF')
    await symlink(join(outside, 'secret.wav'), join(root, 'link.wav'))

    assert.equal((await recordingFile(root, 'Bulerías/take.wav'))?.name, 'take.wav')
    assert.equal(await recordingFile(root, '../' + outside.split('/').at(-1) + '/secret.wav'), null)
    assert.equal(await recordingFile(root, '/etc/passwd.wav'), null)
    assert.equal(await recordingFile(root, '.hidden.wav'), null)
    assert.equal(await recordingFile(root, 'Bulerías/take.txt'), null)
    assert.equal(await recordingFile(root, 'link.wav'), null, 'a symlink out of the folder is refused')
    assert.equal(await recordingFile(root, 'missing.wav'), null)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('the local API creates a missing data folder', async () => {
  assert.ok((await stat(join(dataDir, 'Recordings'))).isDirectory())
  assert.ok((await stat(join(dataDir, 'Charts'))).isDirectory())
  assert.equal(await get('/api/workspace', `127.0.0.1:${port}`), 200)
})
