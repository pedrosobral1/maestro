import { decodeMonoWave } from './wave'

export type Track = { id: string; name: string; file: File }
export const accept = 'audio/*,.wav,.mp3,.m4a,.aiff,.flac,.ogg'

export function trackFromFile(file: File): Track {
  return { id: JSON.stringify([file.name, file.size, file.lastModified]), name: file.name, file }
}

export async function processTrack(action: 'analyze' | 'isolate-guitar', target: Track, signal: AbortSignal, includeKey = false, includeBeats = false) {
  const query = new URLSearchParams()
  if (includeKey) query.set('key', '1')
  if (includeBeats) query.set('beats', '1')
  const send = (body?: Blob) => fetch('/api/' + action + (query.size ? '?' + query.toString() : ''), {
    method: 'POST',
    headers: { 'X-Maestro-Local': '1', 'Content-Type': 'application/octet-stream' },
    body,
    signal,
  })
  let response = await send(target.file)
  if (action === 'analyze' && response.status === 422) {
    const wave = await decodeMonoWave(target.file).catch(() => null)
    signal.throwIfAborted()
    if (wave) response = await send(wave)
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error ?? 'Audio processing could not finish.')
  }
  return response
}
