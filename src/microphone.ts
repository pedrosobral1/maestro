import { waveHeader } from './wave'

type Take = { wave: Blob; seconds: number }
export type Capture = { take: Promise<Take>; stop: () => void }

export async function captureMicrophone(signal: AbortSignal): Promise<Capture> {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    throw new Error('Microphone recording requires a supported browser on localhost or HTTPS.')
  }

  const context = new AudioContext()
  let stream: MediaStream | undefined
  let node: AudioWorkletNode | undefined
  const release = () => {
    stream?.getTracks().forEach(track => track.stop())
    node?.disconnect()
    node?.port.close()
    if (context.state !== 'closed') void context.close().catch(() => {})
  }
  signal.addEventListener('abort', release, { once: true })

  try {
    const resumed = context.resume()
    // Permission may take longer than an interrupted attempt to resume audio.
    void resumed.catch(() => {})
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    })
    signal.throwIfAborted()
    await Promise.all([resumed, context.audioWorklet.addModule('/microphone.worklet.js')])
    signal.throwIfAborted()

    const microphone = context.createMediaStreamSource(stream)
    const capture = new AudioWorkletNode(context, 'maestro-microphone', {
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { maxSamples: Math.floor((100_000_000 - 44) / 2) },
    })
    node = capture
    const stop = () => capture.port.postMessage('stop')
    const take = new Promise<Take>((resolve, reject) => {
      const chunks: ArrayBuffer[] = []
      const finish = () => {
        signal.removeEventListener('abort', cancel)
        signal.removeEventListener('abort', release)
        release()
      }
      const cancel = () => {
        finish()
        reject(signal.reason)
      }
      signal.addEventListener('abort', cancel, { once: true })
      capture.addEventListener('processorerror', () => {
        finish()
        reject(new Error('The microphone stopped unexpectedly. Try recording again.'))
      }, { once: true })
      capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | 'done'>) => {
        if (data !== 'done') {
          chunks.push(data)
          return
        }
        const bytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
        finish()
        resolve({
          wave: new Blob([waveHeader(bytes, context.sampleRate), ...chunks], { type: 'audio/wav' }),
          seconds: bytes / (context.sampleRate * 2),
        })
      }
    })
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', stop, { once: true })
    // The processor writes only to the WAV, so the destination receives silence.
    microphone.connect(capture).connect(context.destination)
    return { take, stop }
  } catch (error) {
    signal.removeEventListener('abort', release)
    release()
    throw error
  }
}
