import type { Arrangement } from './music'

export type Lane = 'Recording' | 'Analysis'
export const arrangementLimit = 1024 * 1024

export async function audioFingerprint(audio: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await audio.arrayBuffer())
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function arrangementDocument(lane: Lane, audio: { id: string; name: string; sha256: string },
  settings: Arrangement, chart: string) {
  const { capo, edits, rhythm, playbackRange } = settings
  return { format: 'maestro-arrangement', version: 1, lane, audio, settings: { capo, edits, rhythm, playbackRange }, chart }
}

function numberIn(value: unknown, min: number, max: number, integer = false): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max &&
    (!integer || Number.isInteger(value))
}

export function parseArrangement(text: string, lane: Lane, sha256: string, trackId: string): Arrangement {
  const data = JSON.parse(text)
  if (data?.format !== 'maestro-arrangement' || data.version !== 1 || typeof data.audio?.id !== 'string'
    || typeof data.chart !== 'string' || data.chart.length > 250_000) {
    throw new Error('Choose a valid Maestro arrangement file.')
  }
  if (data.lane !== lane) throw new Error('Open this arrangement in its original Recording or Analysis tab.')
  if (data.audio.sha256 !== sha256) throw new Error('Open the original audio for this arrangement first.')
  const { capo, edits, rhythm, playbackRange } = data.settings ?? {}
  if (!(capo === null || numberIn(capo, 0, 24, true))
    || !(rhythm?.bpm === null || numberIn(rhythm?.bpm, 20, 360))
    || !(rhythm?.beats === null || numberIn(rhythm?.beats, 1, 16, true))
    || !(rhythm?.beatOne === null || numberIn(rhythm?.beatOne, 0, Number.MAX_SAFE_INTEGER))
    || !numberIn(playbackRange?.start, 0, Number.MAX_SAFE_INTEGER)
    || !(playbackRange.end === null || numberIn(playbackRange.end, playbackRange.start, Number.MAX_SAFE_INTEGER))
    || !edits || typeof edits !== 'object' || Array.isArray(edits)) {
    throw new Error('This arrangement contains invalid settings.')
  }
  const corrected: Record<string, string> = {}
  for (const [key, chord] of Object.entries(edits)) {
    const event = JSON.parse(key)
    if (!Array.isArray(event) || event.length !== 3 || typeof event[0] !== 'string'
      || !numberIn(event[1], 0, Number.MAX_SAFE_INTEGER) || typeof event[2] !== 'string'
      || typeof chord !== 'string' || chord.length > 128) throw new Error('This arrangement contains invalid chord edits.')
    if (event[0] === data.audio.id) event[0] = trackId
    if (event[0] === data.audio.id + ':guitar') event[0] = trackId + ':guitar'
    corrected[JSON.stringify(event)] = chord
  }
  return { capo, edits: corrected, rhythm, playbackRange, chart: data.chart }
}
