import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordingLabels } from '../src/recordingNames.ts'

test('recording labels make duplicate names distinct without changing recordings', () => {
  const recordings = [
    { id: 'newest', name: 'Tarantos.m4a' },
    { id: 'duplicate', name: 'tarantos.m4a' },
    { id: 'numbered', name: 'tarantos (2).m4a' },
    { id: 'original', name: 'tarantos.m4a' },
  ]
  const labels = recordingLabels(recordings)
  assert.deepEqual(recordings.map(file => labels.get(file.id)), [
    'Tarantos (4).m4a', 'tarantos (3).m4a', 'tarantos (2).m4a', 'tarantos.m4a',
  ])
  assert.equal(recordings[0].name, 'Tarantos.m4a')
})

test('recordings whose filenames differ only in displayed spacing have distinct labels', () => {
  const recordings = [
    { id: 'alternate', name: 'Tangos  ensayo.wav' },
    { id: 'first', name: 'Tangos ensayo.wav' },
  ]
  const labels = recordingLabels(recordings)
  assert.deepEqual(recordings.map(file => labels.get(file.id)), ['Tangos ensayo (2).wav', 'Tangos ensayo.wav'])
  assert.equal(recordings[0].name, 'Tangos  ensayo.wav')
})
