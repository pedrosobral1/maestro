import { expect, test } from 'vitest'
import { arrangementDocument, parseArrangement } from '../arrangementFile'
import { playbackBeat, readPlaybackGrid, splitBeatTimes, writeBeatTimes } from '../playbackGrid'

test('editing chart notes keeps the stored beat times out of view and intact', () => {
  const text = 'Beat grid (estimate): 120 BPM · beat 1 at 0:00.00\nMy notes'
  const chart = writeBeatTimes(text, [0, 0.51, 1])
  const { notes, marker } = splitBeatTimes(chart.replaceAll('\n', '\r\n'))
  expect(notes).toBe(text.replaceAll('\n', '\r\n'))
  const edited = marker + '\n' + notes.replace('My notes', 'New notes')
  expect(splitBeatTimes(edited).notes).toContain('New notes')
  expect(readPlaybackGrid(edited)).toEqual(readPlaybackGrid(chart))
})
import { fillIntro, formatChordSection, harmonyStarter, prepareChordSheet, readChordSheet } from '../tablature'

const settings = {
  capo: 2, edits: { [JSON.stringify(['old-id', 12.5, 'Am'])]: 'Am7' }, chart: '',
  rhythm: { bpm: 120, beats: 4, beatOne: 1.5 }, playbackRange: { start: 0, end: null },
}

test('an arrangement round-trips and its edits follow the reopened audio', () => {
  const file = JSON.stringify(arrangementDocument('Analysis', { id: 'old-id', name: 'take.wav', sha256: 'abc' }, settings, 'Intro'))
  const restored = parseArrangement(file, 'Analysis', 'abc', 'new-id')
  expect(restored.chart).toBe('Intro')
  expect(restored.capo).toBe(2)
  expect(restored.edits).toEqual({ [JSON.stringify(['new-id', 12.5, 'Am'])]: 'Am7' })
})

test('an arrangement is refused for other audio, another tab or bad settings', () => {
  const file = (patch: object) => JSON.stringify({ ...arrangementDocument('Analysis', { id: 'a', name: 'a', sha256: 'abc' }, settings, ''), ...patch })
  expect(() => parseArrangement(file({}), 'Analysis', 'other', 'a')).toThrow(/original audio/)
  expect(() => parseArrangement(file({}), 'Recording', 'abc', 'a')).toThrow(/original Recording or Analysis/)
  expect(() => parseArrangement(file({ settings: { ...settings, capo: 30 } }), 'Analysis', 'abc', 'a')).toThrow(/invalid settings/)
  expect(() => parseArrangement(file({ format: 'other' }), 'Analysis', 'abc', 'a')).toThrow(/valid Maestro arrangement/)
})

test('the chord sheet reads the sections it writes', () => {
  const text = formatChordSection('Verse', '3/4', ['Am', 'G', 'F', 'E', 'Am'])
  const [verse] = readChordSheet(text)
  expect(verse.name).toBe('Verse')
  expect(verse.meter).toBe('3/4')
  expect(verse.rows.map(row => row.bars)).toEqual([['Am', 'G', 'F', 'E'], ['Am']])
})

test('fillIntro keeps chords the player wrote and adds rows when needed', () => {
  const sheet = harmonyStarter.replace('|  |  |  |  |', '| Dm |  |  |  |')
  const filled = fillIntro(sheet, '4/4', ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'A', 'B'])
  const [intro] = readChordSheet(filled)
  expect(intro.rows.map(row => row.bars)).toEqual([['Dm', 'B', 'C', 'D'], ['E', 'F', 'G', 'A'], ['B']])
})

test('prepareChordSheet adds a chord section to free notes', () => {
  expect(prepareChordSheet('')).toBe(harmonyStarter)
  expect(readChordSheet(prepareChordSheet('Some notes'))).toHaveLength(1)
})

test('saved beat times drive the highlighted beat during playback', () => {
  const text = writeBeatTimes('Beat grid (estimate): 120 BPM · beat 1 at 0:01.00\n', [1, 1.5, 2, 2.5])
  const grid = readPlaybackGrid(text)
  expect(grid).toMatchObject({ bpm: 120, beatOne: 1, times: [1, 1.5, 2, 2.5] })
  expect(playbackBeat(grid, 0.5)).toBeNull()
  expect(playbackBeat(grid, 1.6)).toBe(1)
  expect(playbackBeat(grid, 2.6)).toBe(3)
  expect(playbackBeat(grid, 4)).toBeNull()
})
