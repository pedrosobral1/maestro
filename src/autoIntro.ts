import { shape } from './music'
import type { ChordEvent, Rhythm } from './music'

export type EstimatedBeatGrid = { bpm: number; times: number[]; duration: number }

export function analysisTiming(estimated: EstimatedBeatGrid | null, rhythm: Rhythm, duration: number) {
  const bpm = rhythm.bpm ?? estimated?.bpm
  const beatOne = rhythm.beatOne ?? estimated?.times[0] ?? 0
  if ((!estimated && rhythm.bpm === null) || !bpm || bpm < 20 || bpm > 360 || beatOne < 0 || beatOne >= duration) return null
  if (estimated && rhythm.bpm === null && rhythm.beatOne === null) return estimated
  const pulse = 60 / bpm
  const times = Array.from({ length: Math.ceil((duration - beatOne) / pulse) }, (_, index) => beatOne + index * pulse)
  return { bpm, times, duration }
}

export function placeChords(events: ChordEvent[], grid: EstimatedBeatGrid, beatsPerBar: number, capo: number | null, extendStart = true) {
  const pulse = 60 / grid.bpm
  const times = [...grid.times]
  const firstChord = events.find(event => event.label !== 'N')?.time ?? 0
  while (extendStart && times[0] - pulse >= Math.max(0, firstChord - pulse / 2)) times.unshift(times[0] - pulse)
  let lastSound = grid.duration
  if (events.at(-1)?.label === 'N') lastSound = Math.min(lastSound, events.at(-1)!.time)
  while (times[times.length - 1] + pulse < lastSound) times.push(times[times.length - 1] + pulse)

  let cursor = 0
  let previous = 'N'
  const bars: string[][] = []
  for (const [beat, time] of times.entries()) {
    const start = beat > 0 ? (times[beat - 1] + time) / 2 : Math.max(0, time - pulse / 2)
    if (start >= lastSound) break
    const end = beat + 1 < times.length ? (time + times[beat + 1]) / 2 : Math.min(lastSound, time + pulse / 2)
    while (cursor + 1 < events.length && events[cursor + 1].time <= start) cursor++
    const weights = new Map<string, number>()
    for (let index = cursor; index < events.length && events[index].time < end; index++) {
      const chord = events[index]
      const overlap = Math.min(end, events[index + 1]?.time ?? lastSound) - Math.max(start, chord.time)
      if (overlap > 0) weights.set(chord.label, (weights.get(chord.label) ?? 0) + overlap)
    }
    const label = [...weights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'N'
    const slot = beat % beatsPerBar
    if (slot === 0) bars.push([])
    const next = label !== 'N' && (slot === 0 || label !== previous) ? shape(label, capo ?? 0) : ''
    bars[bars.length - 1].push(next)
    previous = label
  }
  return {
    beatOne: times[0],
    times,
    bars: bars.map(slots => {
      while (slots.length && slots.at(-1) === '') slots.pop()
      return slots.join(' · ')
    }),
  }
}
