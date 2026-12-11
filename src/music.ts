export type ChordEvent = { id: string; time: number; label: string }
export type Rhythm = { bpm: number | null; beats: number | null; beatOne: number | null }
export type PlaybackRange = { start: number; end: number | null }
export type Arrangement = {
  capo: number | null
  edits: Record<string, string>
  chart: string
  rhythm: Rhythm
  playbackRange: PlaybackRange
}

export function playbackBounds(range: PlaybackRange, duration: number) {
  const end = Math.min(range.end ?? duration, duration)
  return range.start < end ? { start: range.start, end } : { start: 0, end: duration }
}

export function measureLength({ bpm, beats }: Rhythm) {
  if (bpm === null || bpm < 20 || bpm > 360 || beats === null || !Number.isInteger(beats) || beats < 1 || beats > 16) return null
  return beats * 60 / bpm
}

export function basicChord(label: string) {
  const chord = /^([A-G][#b]?)([^/]*)/.exec(label)
  if (!chord) return label
  const [, root, quality] = chord
  return root + (/^(?:m(?!aj)|dim|°|ø|-)/.test(quality) ? 'm' : '')
}

export function chordDraft(events: ChordEvent[], protectedIds: Set<string>) {
  const hidden = new Set<string>()
  for (let index = 0; index + 2 < events.length; index++) {
    const first = events[index]
    if (first.label === 'N' || events[index + 1].time - first.time < 1) continue
    for (let end = index + 2; end <= Math.min(index + 4, events.length - 2); end++) {
      const previous = events[end - 1]
      const next = events[end]
      if (previous.label === 'N' || protectedIds.has(previous.id) || next.time - previous.time >= 1) break
      if (next.label !== first.label || protectedIds.has(next.id) || events[end + 1].time - next.time < 1) continue
      for (let other = index + 1; other <= end; other++) hidden.add(events[other].id)
      break
    }
  }
  return hidden
}

const pitchNames = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
const roots: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

function transposeNote(note: string, accidental: string, semitones: number) {
  const offset = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0
  return pitchNames[((roots[note] + offset + semitones) % 12 + 12) % 12]
}

export function shape(label: string, capo: number | null) {
  if (label === 'N') return '—'
  if (capo === null) return '—'
  if (capo === 0) return label

  return label.replace(/(^|\/)([A-G])([#b]?)(?=\S|$)/g, (_, prefix, note, accidental) => {
    return prefix + transposeNote(note, accidental, -capo)
  })
}

export function keyShape(soundingKey: string, capo: number | null) {
  if (capo === null || !/^[A-G][#b♯♭]?(?=\s|$)/.test(soundingKey)) return null
  if (capo === 0) return pretty(soundingKey)
  return pretty(soundingKey.replace(/(^|\(also consider )([A-G])([#b♯♭]?)(?=\s|$)/g, (_, prefix, note, accidental) => {
    return prefix + transposeNote(note, accidental.replace('♯', '#').replace('♭', 'b'), -capo)
  }))
}

export function pretty(label: string) {
  if (label === 'N') return 'No chord'
  return label.replaceAll('#', '♯').replace(/([A-G])b/g, '$1♭')
}

export function timecode(seconds: number, precision = false) {
  const scaled = Math.floor(Math.max(0, seconds) * 100 + 1e-8)
  const whole = Math.floor(scaled / 100)
  const clock = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
  return precision ? `${clock}.${String(scaled % 100).padStart(2, '0')}` : clock
}
