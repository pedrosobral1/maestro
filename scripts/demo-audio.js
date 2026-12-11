// Writes a synthetic guitar take for trying Maestro: the Andalusian cadence Am–G–F–E at 100 BPM.
// Plucked strings use the Karplus–Strong algorithm, so the take has no copyright and needs no download.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { recordingsDir } from '../server/workspace.js'

const rate = 44100
const beat = 60 / 100
const chords = { Am: [45, 52, 57, 60, 64], G: [43, 47, 50, 55, 59, 67], F: [41, 48, 53, 57, 60, 65], E: [40, 47, 52, 56, 59, 64] }
const progression = [...Array(3)].flatMap(() => ['Am', 'G', 'F', 'E']).concat('Am')

let seed = 7
const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 30 - 1

function pluck(frequency, seconds) {
  const period = Math.round(rate / frequency)
  const buffer = Float64Array.from({ length: period }, random)
  const out = new Float64Array(Math.round(rate * seconds))
  for (let index = 0; index < out.length; index++) {
    const slot = index % period
    out[index] = buffer[slot]
    buffer[slot] = 0.996 * 0.5 * (buffer[slot] + buffer[(slot + 1) % period])
  }
  return out
}

const audio = new Float64Array(Math.round(rate * (progression.length * 4 * beat + 1.5)))
progression.forEach((chord, bar) => {
  const last = bar === progression.length - 1
  for (let pulse = 0; pulse < (last ? 1 : 4); pulse++) {
    const start = (bar * 4 + pulse) * beat
    chords[chord].forEach((note, string) => {
      const tone = pluck(440 * 2 ** ((note - 69) / 12), beat * (last ? 4 : 1.05))
      const offset = Math.round(rate * (start + string * 0.012))
      const gain = pulse === 0 ? 1 : 0.6
      for (let index = 0; index < tone.length && offset + index < audio.length; index++) audio[offset + index] += tone[index] * gain
    })
  }
})

const peak = audio.reduce((max, value) => Math.max(max, Math.abs(value)), 0) * 1.1
const wave = Buffer.alloc(44 + audio.length * 2)
wave.write('RIFF', 0); wave.writeUInt32LE(36 + audio.length * 2, 4); wave.write('WAVE', 8)
wave.write('fmt ', 12); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22)
wave.writeUInt32LE(rate, 24); wave.writeUInt32LE(rate * 2, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34)
wave.write('data', 36); wave.writeUInt32LE(audio.length * 2, 40)
audio.forEach((value, index) => wave.writeInt16LE(Math.round((value / peak) * 32767), 44 + index * 2))

mkdirSync(recordingsDir, { recursive: true })
const file = join(recordingsDir, 'Andalusian cadence (demo).wav')
writeFileSync(file, wave)
process.stdout.write(`Wrote ${file}\n`)
