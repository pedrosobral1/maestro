export const waveAppearance = {
  height: 118,
  waveColor: '#a5b9ae',
  progressColor: '#23574a',
  cursorColor: '#e76b4e',
  cursorWidth: 2,
  barWidth: 3,
  barGap: 2,
  barRadius: 2,
  dragToSeek: true,
}

export function waveHeader(bytes: number, sampleRate: number) {
  const header = new ArrayBuffer(44)
  const data = new DataView(header)
  const label = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) data.setUint8(offset + i, text.charCodeAt(i))
  }
  label(0, 'RIFF')
  data.setUint32(4, bytes + 36, true)
  label(8, 'WAVE')
  label(12, 'fmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, 1, true)
  data.setUint32(24, sampleRate, true)
  data.setUint32(28, sampleRate * 2, true)
  data.setUint16(32, 2, true)
  data.setUint16(34, 16, true)
  label(36, 'data')
  data.setUint32(40, bytes, true)
  return header
}

export async function decodeMonoWave(source: Blob) {
  const sampleRate = 44100
  const context = new OfflineAudioContext(1, 1, sampleRate)
  const audio = await context.decodeAudioData(await source.arrayBuffer())
  const bytes = audio.length * 2
  if (bytes + 44 > 100 * 1024 * 1024) throw new Error('Choose a shorter file for chord analysis.')
  const samples = new ArrayBuffer(bytes)
  const pcm = new DataView(samples)
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index))
  for (let frame = 0; frame < audio.length; frame++) {
    let mix = 0
    for (const channel of channels) mix += channel[frame]
    const sample = Math.max(-1, Math.min(1, mix / channels.length))
    pcm.setInt16(frame * 2, sample * (sample < 0 ? 32768 : 32767), true)
  }
  return new Blob([waveHeader(bytes, sampleRate), samples], { type: 'audio/wav' })
}
