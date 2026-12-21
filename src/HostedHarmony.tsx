import { useEffect, useState } from 'react'
import { placeChords } from './autoIntro'
import type { EstimatedBeatGrid } from './autoIntro'
import { CapoSelect, fretOptions } from './CapoSelect'
import { cloudRequest, uploadDeviceAudio } from './hostedStorage'
import { chordDraft, timecode } from './music'
import type { ChordEvent } from './music'
import { readPlaybackGrid, writeBeatTimes } from './playbackGrid'
import { beatsInMeter, fillIntro, harmonyStarter, prepareChordSheet, readChordSheet } from './tablature'

type Analysis = {
  events: ChordEvent[]
  key: { note: string; mode: string } | null
  beatGrid: EstimatedBeatGrid | null
  beatError?: string
}
type Job = { status: 'idle' | 'pending' } | { status: 'failed'; error: string }
  | { status: 'complete'; analysis: Analysis }

const capoLine = /^Capo:[ \t]*([^\r\n]*)/mi

function readCapo(chart: string) {
  const entry = capoLine.exec(chart)?.[1].trim()
  if (entry?.toLowerCase() === 'no capo') return 0
  const fret = Number(/^Fret (\d{1,2})$/i.exec(entry ?? '')?.[1])
  return fretOptions.includes(fret) ? fret : null
}

function withCapo(chart: string, capo: number | null) {
  const line = 'Capo: ' + (capo === null ? 'Unspecified' : capo === 0 ? 'No capo' : 'Fret ' + capo)
  return capoLine.test(chart) ? chart.replace(capoLine, line) : line + '\n' + chart
}

function metronomeGrid(chart: string) {
  const saved = readPlaybackGrid(chart)
  return saved?.metronome && saved.times && saved.bpm >= 20 && saved.bpm <= 360 ? saved : null
}

function draftChart(chart: string, analysis: Analysis) {
  let text = prepareChordSheet(chart)
  const keyLine = /^Sounding key \(estimate\):([^\r\n]*)/m
  const existing = keyLine.exec(text)
  if (analysis.key) {
    const line = `Sounding key (estimate): ${analysis.key.note} ${analysis.key.mode}`
    if (!existing) text = line + '\n' + text
    else if (['', '—', 'Unclear from this recording'].includes(existing[1].trim())) text = text.replace(keyLine, line)
  }
  const metronome = metronomeGrid(text)
  const timing = metronome?.times ? {
    bpm: metronome.bpm, times: metronome.times, duration: analysis.events.at(-1)?.time ?? 0,
  } : analysis.beatGrid
  if (!timing) return text

  const meter = readChordSheet(text).find(section => section.name.toLowerCase() === 'intro')?.meter ?? '4/4'
  const capo = readCapo(text)
  const events = analysis.events
  const hidden = chordDraft(events, new Set())
  const { bars, times, beatOne } = placeChords(events.filter(event => !hidden.has(event.id)), timing, beatsInMeter(meter), capo)
  if (!bars.some(Boolean)) return text
  text = fillIntro(text, meter, bars)
  const gridLine = /^Beat grid \(estimate\):[^\r\n]*/m
  if (metronome) return text
  const line = `Beat grid (estimate): ${timing.bpm} BPM · beat 1 at ${timecode(beatOne, true)}`
  return writeBeatTimes(gridLine.test(text) ? text.replace(gridLine, line) : line + '\n' + text, times)
}

export function HostedHarmony({ fileId, deviceAudio, chart, enabled, disabled, update }: {
  fileId: string; deviceAudio?: { url: string; name: string }; chart: string; enabled: boolean; disabled: boolean; update: (text: string) => void
}) {
  const [job, setJob] = useState<Job>()
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const [check, setCheck] = useState(0)
  const path = (deviceAudio ? '/device-recordings/' : '/files/') + encodeURIComponent(fileId) + '/analysis'

  useEffect(() => {
    if (!enabled) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const next = await cloudRequest<Job>(path)
        if (!active) return
        setJob(next)
        if (next.status === 'pending') timer = setTimeout(poll, 5_000)
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not check harmony analysis.')
      }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [enabled, path, check])

  async function start() {
    setStarting(true)
    setError('')
    try {
      const next = deviceAudio ? await analyzeDeviceRecording(path, deviceAudio) : await cloudRequest<Job>(path, 'POST', {})
      setJob(next)
      if (next.status === 'pending') setCheck(value => value + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start harmony analysis.')
    } finally { setStarting(false) }
  }

  const result = job?.status === 'complete' ? job.analysis : null
  const timingAvailable = result && (result.beatGrid || metronomeGrid(chart))
  const capo = readCapo(chart)
  const analysing = starting || job?.status === 'pending'
  function startEmptyDraft() {
    const starter = withCapo(harmonyStarter, capo)
    if (chart === starter) return
    if (chart.replace(capoLine, '').trim() && !window.confirm('Replace the current chart with an empty harmony draft?')) return
    update(starter)
  }

  return <div>
    <div className="harmony-tools hosted-harmony-tools">
      <CapoSelect id="hosted-recording-capo" value={capo} disabled={disabled} onChange={fret => update(withCapo(chart, fret))} />
      {enabled && (result ? <strong role="status">Done</strong> : <button type="button" className="button plain"
        disabled={disabled || analysing || !job || Boolean(error)} onClick={() => void start()}>
        {analysing ? 'Analysing harmony…' : 'Analyse harmony'}
      </button>)}
      {timingAvailable && <button type="button" className="button plain" disabled={disabled} onClick={() => update(draftChart(chart, result))}>
        Apply harmony draft
      </button>}
      <button type="button" className="button plain" disabled={disabled} onClick={startEmptyDraft}>Empty harmony draft</button>
    </div>
    {analysing && !error && <p role="status" className="storage-note">Analysing the chords, key and tempo.</p>}
    {job?.status === 'failed' && <p role="alert">{job.error}</p>}
    {error && <><p role="alert">{error}</p><button type="button" className="button plain"
      onClick={() => { setError(''); setCheck(value => value + 1) }}>Check again</button></>}
    {result && <>
      <p>Maestro estimates {result.key ? `${result.key.note} ${result.key.mode}` : 'an unclear key'}
        {result.beatGrid ? ` · ${result.beatGrid.bpm} BPM` : ''}.</p>
      {result.beatError && <p>{result.beatError}</p>}
      <details>
        <summary>Review timed chord estimates</summary>
        <ul>{result.events.map(event => <li key={event.id}>{timecode(event.time, true)} · {event.label === 'N' ? 'No chord' : event.label}</li>)}</ul>
      </details>
      {!timingAvailable && <p>Use the timed chord estimates to fill the chart manually.</p>}
    </>}
  </div>
}

async function analyzeDeviceRecording(path: string, { url, name }: { url: string; name: string }) {
  if (!url.startsWith('blob:')) throw new Error('Reopen the recording from this device.')
  const response = await fetch(url)
  if (!response.ok) throw new Error('Could not read the recording. Reopen it and try again.')
  const audio = await response.blob()
  if (!audio.size || audio.size > 20 * 1024 * 1024) throw new Error('Choose a recording under 20 MB for analysis.')
  const types = new Map([
    ['wav', 'audio/wav'], ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['aiff', 'audio/aiff'],
    ['aif', 'audio/aiff'], ['flac', 'audio/flac'], ['ogg', 'audio/ogg'], ['webm', 'audio/webm'],
  ])
  const mime = audio.type.split(';')[0]
  const contentType = mime.startsWith('audio/') ? mime : types.get(name.split('.').at(-1)?.toLowerCase() ?? '')
  if (!contentType) throw new Error('Choose a supported audio recording.')
  return uploadDeviceAudio<Job>(path, audio, contentType)
}
