import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMoises, normalizeMoises } from './moises.js'

test('Music AI device upload uses the signed PUT URL with no API credential', async () => {
  const audio = Buffer.from('fixture audio')
  const uploadUrl = 'https://storage.googleapis.com/moises/fixture?put=signature'
  const downloadUrl = 'https://storage.googleapis.com/moises/fixture?get=signature'
  const provider = createMoises({ apiKey: 'fixture', workflow: 'fixture', request: async (target, options) => {
    const url = new URL(target)
    if (url.origin === 'https://api.music.ai') {
      assert.equal(url.pathname, '/v1/upload')
      assert.equal(options.headers.Authorization, 'fixture')
      return Response.json({ uploadUrl, downloadUrl })
    }
    assert.equal(url.href, uploadUrl)
    assert.equal(options.method, 'PUT')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(options.headers, { 'Content-Type': 'audio/wav' })
    assert.equal(options.body, audio)
    return new Response(null, { status: 200 })
  } })
  assert.equal(await provider.upload(audio, 'audio/wav'), downloadUrl)
})

test('Music AI jobs normalize to the existing detector response', async () => {
  const provider = createMoises({ apiKey: 'fixture', workflow: 'fixture/workflow', request: async (target, options) => {
    const url = new URL(target)
    assert.equal(options.redirect, 'error')
    if (url.pathname === '/v1/job') {
      assert.equal(options.headers.Authorization, 'fixture')
      assert.deepEqual(JSON.parse(options.body), {
        name: 'Maestro harmony', workflow: 'fixture/workflow', params: { inputUrl: 'https://files.example/recording' },
      })
      return Response.json({ id: 'test-job' })
    }
    if (url.pathname === '/v1/job/test-job') {
      return Response.json({ status: 'SUCCEEDED', result: {
        chordMap: 'https://cdn.music.ai/test/chordMap.json', key: 'E Major', bpm: 120,
        beatMap: '[{"start":0},{"start":0.5},{"start":1},{"start":1.5}]',
      } })
    }
    assert.equal(url.href, 'https://cdn.music.ai/test/chordMap.json')
    assert.equal(options.headers, undefined)
    return Response.json([{ start: 0, end: 1, chord: 'E' }, { start: 1, end: 2, chord: 'F' }])
  } })
  const id = await provider.submit('https://files.example/recording')
  assert.deepEqual(await provider.status(id), { status: 'SUCCEEDED', result: {
    detector: 'Moises',
    events: [{ id: '0', time: 0, label: 'E' }, { id: '1', time: 1, label: 'F' }, { id: '2', time: 2, label: 'N' }],
    key: { note: 'E', mode: 'major', alternative: null },
    beatGrid: { bpm: 120, times: [0, 0.5, 1, 1.5], duration: 2 },
  } })
})

test('rejects invalid analysis and refuses output URLs outside the configured origin', async () => {
  assert.equal(normalizeMoises({ chordMap: [{ start: 0, end: 1, chord: 'N' }] }), null)
  assert.throws(() => normalizeMoises({ chordMap: [{ start: -1, end: 1, chord: 'F' }] }), /Invalid chord/)
  const provider = createMoises({ apiKey: 'fixture', workflow: 'fixture', request: async url => {
    assert.equal(new URL(url).origin, 'https://api.music.ai')
    return Response.json({ status: 'SUCCEEDED', result: { chordMap: 'https://unexpected.example/chords' } })
  } })
  await assert.rejects(() => provider.status('test-job'), /Unexpected Music AI output origin/)
})
