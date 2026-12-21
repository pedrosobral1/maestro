import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLocalAnalyzer } from './analyzer-client.js'

test('local analyser provider runs device and cloud audio through the socket', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'maestro-analyzer-test-'))
  const socket = join(directory, 'analyzer.sock')
  const analysis = { detector: 'Chordino', events: [{ id: '0', time: 0, label: 'E' }], key: null, beatGrid: null }
  const received = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const audio = Buffer.concat(chunks).toString()
    received.push(audio)
    const [status, body] = audio === 'silence' ? [422, { error: 'Chordino found no chords in this recording.' }]
      : audio === 'crash' ? [500, { error: 'internal detail' }] : [200, analysis]
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  }).listen(socket)
  await once(server, 'listening')
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }) })

  const provider = createLocalAnalyzer({ socket, fetchAudio: async url => Buffer.from(url === 'https://bucket.invalid/silent' ? 'silence' : 'crash') })
  async function settle(id) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const state = await provider.status(id)
      if (state.status !== 'RUNNING') return state
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('Job did not finish.')
  }

  const device = await provider.submit(await provider.upload(Buffer.from('take')))
  assert.deepEqual(await settle(device), { status: 'SUCCEEDED', result: analysis })
  assert.deepEqual(await settle(await provider.submit('https://bucket.invalid/silent')),
    { status: 'FAILED', error: 'Chordino found no chords in this recording.' })
  assert.deepEqual(await settle(await provider.submit('https://bucket.invalid/other')), { status: 'FAILED', error: undefined },
    'internal errors are not shown to the user')
  assert.equal((await provider.status('unknown')).status, 'FAILED')
  assert.deepEqual(received, ['take', 'silence', 'crash'])
})
