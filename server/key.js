// The Vamp bothchroma output contains 12 bass bins followed by 12 mid bins, both starting at A.
const pitchNames = ['A', 'B♭', 'B', 'C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯']
const profiles = [
  ['major', [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]],
  ['minor', [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]],
  // Flamenco harmony can use both thirds with a major tonic chord and a prominent flat second.
  ['flamenco Phrygian', [6.4, 4.7, 1.8, 3.9, 3.8, 4.2, 1.6, 5, 3.1, 1.9, 3.7, 1.8]],
]

function correlation(x, y) {
  const xm = x.reduce((sum, value) => sum + value, 0) / x.length
  const ym = y.reduce((sum, value) => sum + value, 0) / y.length
  const centeredX = x.map(value => value - xm)
  const centeredY = y.map(value => value - ym)
  const norms = Math.hypot(...centeredX) * Math.hypot(...centeredY)
  return norms ? centeredX.reduce((sum, value, i) => sum + value * centeredY[i], 0) / norms : 0
}

export function estimateKey(output) {
  const totals = [Array(12).fill(0), Array(12).fill(0)]
  let frames = 0
  for (const line of output.split('\n')) {
    const separator = line.indexOf(':')
    if (separator < 0) continue
    const values = line.slice(separator + 1).trim().split(/\s+/).map(Number)
    if (values.length !== 24 || values.some(value => !Number.isFinite(value) || value < 0)) continue
    const energy = values.reduce((sum, value) => sum + value, 0)
    if (energy <= 0) continue
    frames++
    for (const [index, bands] of totals.entries()) {
      const row = values.slice(index * 12, (index + 1) * 12)
      const sum = row.reduce((total, value) => total + value, 0)
      if (sum) row.forEach((value, note) => { bands[note] += value / sum * Math.sqrt(energy) })
    }
  }
  if (frames < 25) return null

  const [bass, mid] = totals
  const strongestBass = Math.max(...bass)
  if (strongestBass === 0 || !mid.some(Boolean)) return null

  const candidates = pitchNames.flatMap((note, root) => {
    const relative = mid.map((_, index) => mid[(root + index) % 12])
    return profiles.map(([mode, profile]) => ({
      note, mode,
      score: 0.62 * correlation(relative, profile) + 0.38 * bass[root] / strongestBass,
    }))
  }).sort((a, b) => b.score - a.score)
  const [winner, runnerUp] = candidates
  if (winner.score < 0.5) return null
  return {
    note: winner.note,
    mode: winner.mode,
    uncertain: winner.score - runnerUp.score < 0.08,
    alternative: winner.score - runnerUp.score < 0.08 ? { note: runnerUp.note, mode: runnerUp.mode } : null,
  }
}
