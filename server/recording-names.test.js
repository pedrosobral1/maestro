import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordingLabels } from '../src/recordingNames.ts'

test('recording labels distinguish duplicates and reserve existing numbered filenames', () => {
  const recordings = [
    { id: 'alternate', name: 'Tangos  ensayo.wav' },
    { id: 'duplicate', name: 'Tangos ensayo.wav' },
    { id: 'numbered', name: 'Tangos ensayo (2).wav' },
    { id: 'original', name: 'Tangos ensayo.wav' },
  ]
  const labels = recordingLabels(recordings)
  assert.deepEqual(recordings.map(file => labels.get(file.id)), [
    'Tangos ensayo (4).wav', 'Tangos ensayo (3).wav', 'Tangos ensayo (2).wav', 'Tangos ensayo.wav',
  ])
  assert.equal(recordings[0].name, 'Tangos  ensayo.wav')
})
