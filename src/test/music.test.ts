import { describe, expect, test } from 'vitest'
import { basicChord, chordDraft, keyShape, measureLength, playbackBounds, pretty, shape, timecode } from '../music'

describe('shape: the chord a guitarist fingers with a capo', () => {
  test('moves the root and the bass note down by the capo fret', () => {
    expect(shape('E', 2)).toBe('D')
    expect(shape('Am7', 3)).toBe('F#m7')
    expect(shape('C/E', 2)).toBe('Bb/D')
    expect(shape('Bb', 1)).toBe('A')
  })
  test('keeps the label with no capo and hides it when the capo is unknown', () => {
    expect(shape('F#m', 0)).toBe('F#m')
    expect(shape('F#m', null)).toBe('—')
    expect(shape('N', 2)).toBe('—')
  })
})

test('keyShape transposes the estimate and its alternative', () => {
  expect(keyShape('E minor (also consider G major)', 2)).toBe('D minor (also consider F major)')
  expect(keyShape('A♭ major', 1)).toBe('G major')
  expect(keyShape('Unclear from this recording', 2)).toBeNull()
})

test('basicChord reduces detector labels to major or minor', () => {
  expect(basicChord('Amaj7')).toBe('A')
  expect(basicChord('Am7')).toBe('Am')
  expect(basicChord('Bdim')).toBe('Bm')
  expect(basicChord('C#/G#')).toBe('C#')
  expect(basicChord('N')).toBe('N')
})

test('chordDraft hides a brief detour that returns to the held chord', () => {
  const events = [
    { id: '0', time: 0, label: 'Am' },
    { id: '1', time: 2.0, label: 'G' },
    { id: '2', time: 2.4, label: 'Am' },
    { id: '3', time: 4, label: 'E' },
  ]
  expect([...chordDraft(events, new Set())]).toEqual(['1', '2'])
  expect([...chordDraft(events, new Set(['1']))], 'a confirmed chord is never hidden').toEqual([])
})

test('measureLength rejects tempos and metres outside the editor range', () => {
  expect(measureLength({ bpm: 120, beats: 4, beatOne: 0 })).toBe(2)
  expect(measureLength({ bpm: 10, beats: 4, beatOne: 0 })).toBeNull()
  expect(measureLength({ bpm: 120, beats: 2.5, beatOne: 0 })).toBeNull()
})

test('playbackBounds falls back to the whole take when the range is empty', () => {
  expect(playbackBounds({ start: 5, end: 20 }, 60)).toEqual({ start: 5, end: 20 })
  expect(playbackBounds({ start: 5, end: null }, 60)).toEqual({ start: 5, end: 60 })
  expect(playbackBounds({ start: 30, end: 10 }, 60)).toEqual({ start: 0, end: 60 })
})

test('pretty and timecode format for display', () => {
  expect(pretty('F#m/Bb')).toBe('F♯m/B♭')
  expect(pretty('N')).toBe('No chord')
  expect(timecode(83.456)).toBe('1:23')
  expect(timecode(83.456, true)).toBe('1:23.45')
  expect(timecode(-3)).toBe('0:00')
})
