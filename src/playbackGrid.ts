type PlaybackGrid = { bpm: number; beatOne: number; times?: number[]; metronome: boolean }

const beatTimesLine = /^<!-- Maestro beat times: ([0-9.,]+) -->(?=\r?$)/m

export function splitBeatTimes(text: string) {
  const match = beatTimesLine.exec(text)
  if (!match) return { notes: text, marker: '' }
  const after = match.index + match[0].length
  return { notes: text.slice(0, match.index) + text.slice(after).replace(/^\r?\n/, ''), marker: match[0] }
}

export function writeBeatTimes(text: string, times: number[]) {
  const marker = '<!-- Maestro beat times: ' + times.map(time => Number(time.toFixed(3))).join(',') + ' -->'
  if (beatTimesLine.test(text)) return text.replace(beatTimesLine, marker)
  const grid = /^Beat grid \(estimate\):[^\r\n]*/m
  return grid.test(text) ? text.replace(grid, line => line + '\n' + marker) : marker + '\n' + text
}

export function readPlaybackGrid(text: string): PlaybackGrid | null {
  const line = /^Beat grid \(estimate\): (\d+(?:\.\d+)?) BPM · beat 1 at (\d+):([0-5]\d(?:\.\d+)?)([^\r\n]*)/m.exec(text)
  if (!line || Number(line[1]) <= 0) return null
  const bpm = Number(line[1])
  const beatOne = Number(line[2]) * 60 + Number(line[3])
  const times = beatTimesLine.exec(text)?.[1].split(',').map(Number)
  return {
    bpm, beatOne, metronome: line[4].includes('· metronome clicks'),
    times: times && times.every((time, index) => Number.isFinite(time) && (index === 0 || time > times[index - 1])) ? times : undefined,
  }
}

export function playbackBeat(grid: PlaybackGrid | null, seconds: number) {
  if (!grid) return null
  const playingFrom = grid.times?.[0] ?? grid.beatOne
  const pulse = 60 / grid.bpm
  if (seconds < Math.max(0, playingFrom - pulse / 2)) return null
  if (!grid.times) return Math.max(0, Math.floor((seconds - playingFrom) / pulse))

  const times = grid.times
  if (seconds >= times[times.length - 1] + pulse) return null
  let left = 0
  let right = times.length
  while (left + 1 < right) {
    const middle = Math.floor((left + right) / 2)
    if (times[middle] <= seconds) left = middle
    else right = middle
  }
  return left
}
