// Harmony analysis shared by local Maestro (/api/analyze) and the server's sandboxed analyser
// (server/analyzer.js), so a take gives the same chords, key and beats in both places.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { estimateKey } from './key.js'

const run = promisify(execFile)

const host = process.env.MAESTRO_VAMP_HOST
  || ['/opt/homebrew/opt/vamp-plugin-sdk/bin/vamp-simple-host', '/usr/bin/vamp-simple-host'].find(existsSync) || 'vamp-simple-host'
const beatsPython = process.env.MAESTRO_BEATS_PYTHON || fileURLToPath(new URL('../.venv-beats/bin/python', import.meta.url))
const beatsScript = fileURLToPath(new URL('./track-beats.py', import.meta.url))

// A missing local tool is the server's state, not a bad request: 503 tells the app to show the setup hint.
export function unavailable(message) {
  const error = new Error(message)
  error.status = 503
  return error
}

// ffmpeg decodes on macOS and Linux alike, so the Mac and a server feed the analysers the same WAV.
// Uploads are untrusted: only local-file input and plain audio containers are allowed, so a crafted
// playlist (HLS, concat) cannot make ffmpeg read other files or reach the network.
const ffmpeg = process.env.MAESTRO_FFMPEG || ['/opt/homebrew/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync) || 'ffmpeg'
const audioFormats = 'wav,w64,mp3,mov,mp4,m4a,aiff,flac,ogg,matroska,webm,aac'

export async function decodeAudio(input, workdir, signal, mono) {
  const wav = join(workdir, 'analysis.wav')
  try {
    await run(ffmpeg, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file',
      '-format_whitelist', audioFormats, '-i', input,
      '-vn', '-sn', '-dn', ...(mono ? ['-ac', '1'] : []), '-c:a', 'pcm_s16le', '-f', 'wav', '-y', wav,
    ], { timeout: 60_000, maxBuffer: 1024 * 1024, signal })
  } catch (cause) {
    if (signal.aborted) throw cause
    if (cause.code === 'ENOENT') throw unavailable('ffmpeg is not installed. Follow "Chord detection" in the Maestro README, or set MAESTRO_FFMPEG.')
    const error = new Error('Could not decode this recording. Try a WAV, M4A, or MP3 file.')
    error.status = 422
    throw error
  }
  return wav
}

export async function detectChords(input, workdir, signal, { includeKey, includeBeats }) {
  const wav = await decodeAudio(input, workdir, signal, true)
  let stdout
  try {
    ({ stdout } = await run(host, ['nnls-chroma:chordino:simplechord', wav], {
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
      signal,
    }))
  } catch (error) {
    if (signal.aborted) throw error
    throw unavailable(error.code === 'ENOENT'
      ? 'The Vamp host is not installed. Follow "Chord detection" in the Maestro README, or set MAESTRO_VAMP_HOST.'
      : 'Chordino could not finish. Check that the Vamp host and Chordino plugin are installed.')
  }

  const events = Array.from(stdout.matchAll(/^\s*(\d+(?:\.\d+)?):[ \t]+(\S[^\r\n]*)$/gm), ([, seconds, label], index) => ({
    id: String(index),
    time: Number(seconds),
    label: label.trim(),
  }))
  if (!events.length) {
    const error = new Error('Chordino found no chords in this recording. Try a take with clear guitar chords.')
    error.status = 422
    throw error
  }
  const result = { detector: 'Chordino', events }
  if (includeKey) {
    try {
      const chroma = await run(host, ['nnls-chroma:nnls-chroma:bothchroma', wav], {
        timeout: 120_000, maxBuffer: 64 * 1024 * 1024, signal,
      })
      result.key = estimateKey(chroma.stdout)
    } catch (error) {
      if (signal.aborted) throw error
      process.stderr.write((error.stderr || error.message) + '\n')
      result.key = null
    }
  }
  if (includeBeats) {
    try {
      const beats = await run(beatsPython, [beatsScript, wav], { timeout: 180_000, signal, maxBuffer: 4 * 1024 * 1024 })
      result.beatGrid = JSON.parse(beats.stdout)
    } catch (error) {
      if (signal.aborted) throw error
      process.stderr.write((error.stderr || error.message) + '\n')
      result.beatGrid = null
      result.beatError = error.code === 'ENOENT'
        ? 'Install the beat tracker using the Maestro README.'
        : 'Beat detection could not finish.'
    }
  }
  return result
}
