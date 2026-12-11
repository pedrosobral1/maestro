import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { AudioLines, BookOpen, ChevronLeft, ChevronRight, Download, FileAudio, FilePlus2, FolderOpen, Guitar, Layers, ListMusic, Mic, Pause, Play, Plus, Repeat2, ScanLine, Waves } from 'lucide-react'
import WaveSurfer from 'wavesurfer.js'
import { basicChord, chordDraft, keyShape, measureLength, playbackBounds, pretty, shape, timecode } from './music'
import type { Arrangement, ChordEvent, PlaybackRange, Rhythm } from './music'
import { NewRecording } from './NewRecording'
import { Study } from './Study'
import { styles } from './studyStorage'
import { arrangementDocument, arrangementLimit, audioFingerprint, parseArrangement } from './arrangementFile'
import { download } from './download'
import { useDraft } from './useDraft'
import { beatsInMeter, fillIntro, formatChordSection, harmonyStarter, prepareChordSheet, readChordSheet } from './tablature'
import type { Meter } from './tablature'
import { analysisTiming, placeChords } from './autoIntro'
import type { EstimatedBeatGrid } from './autoIntro'
import { ChordSheet } from './ChordSheet'
import { playbackBeat, readPlaybackGrid, writeBeatTimes } from './playbackGrid'
import { OnlineLibrary } from './OnlineLibrary'
import { RecordingLibrary } from './RecordingLibrary'
import { AccountWorkspace } from './HostedApp'
import { decodeMonoWave, waveAppearance } from './wave'
import './style.css'

type Track = { id: string; name: string; file?: File }
type TrackView = 'original' | 'isolated' | 'guitar'
type TonalCenter = { note: string; mode: string }
type HarmonyKey = TonalCenter & { alternative: TonalCenter | null }
const demo: Track = { id: 'tangos-first', name: 'Tangos general' }
const hostedLibraryUrl = import.meta.env.VITE_MAESTRO_LIBRARY_URL as string | undefined
const accept = 'audio/*,.wav,.mp3,.m4a,.aiff,.flac,.ogg'
const fretOptions = Array.from({ length: 24 }, (_, index) => index + 1)
const emptyEvents: ChordEvent[] = []
// Pedro supplied the shapes. The positions are the corresponding Chordino timestamps.
const tangosPassage = new Map([
  [25.088, 'B'], [29.525333334, 'C'], [30.336, 'B'],
  [35.072, 'C'], [35.669333334, 'D'], [36.608, 'C'], [37.290666667, 'B'],
])
const tangosPassingNotes = new Set([27.093333334, 28.970666667])
const tangosFalseta = { start: 42.24, end: 55.8, label: 'B' }
const sections = [
  { id: 'recording', name: 'Recording', icon: Mic },
  { id: 'analysis', name: 'Analysis', icon: ScanLine },
  { id: 'study', name: 'Study', icon: BookOpen },
] as const

function subscribeToLocation(change: () => void) {
  window.addEventListener('hashchange', change)
  return () => window.removeEventListener('hashchange', change)
}

function currentLocation() {
  return window.location.hash.slice(1)
}

function trackFromFile(file: File): Track {
  return { id: JSON.stringify([file.name, file.size, file.lastModified]), name: file.name, file }
}

async function processTrack(action: 'analyze' | 'isolate-guitar', target: Track, signal: AbortSignal, includeKey = false, includeBeats = false) {
  const query = new URLSearchParams()
  if (!target.file) query.set('demo', '1')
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
    let source: Blob | undefined = target.file
    if (!source) {
      const demoAudio = await fetch('/api/demo/audio', { signal })
      if (demoAudio.ok) source = await demoAudio.blob()
    }
    const wave = source && await decodeMonoWave(source).catch(() => null)
    signal.throwIfAborted()
    if (wave) {
      query.delete('demo')
      response = await send(wave)
    }
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error ?? 'Audio processing could not finish.')
  }
  return response
}

function arrangementKey(recording: Track, lane: 'Recording' | 'Analysis') {
  return (lane === 'Recording' ? 'maestro:recording:' : 'maestro:arrangement:') + recording.id
}

function initialArrangement(recording: Track, lane: 'Recording' | 'Analysis'): Arrangement {
  const fallback = {
    capo: recording.file ? null : 2, edits: {}, chart: '',
    rhythm: { bpm: null, beats: recording.file ? null : 4, beatOne: null },
    playbackRange: { start: 0, end: null },
  }
  try {
    const raw = localStorage.getItem(arrangementKey(recording, lane))
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback
  } catch {
    return fallback
  }
}

function App() {
  const [workspace, setWorkspace] = useState<{ local: boolean; library: boolean; accounts?: boolean }>()
  const [accountSession, setAccountSession] = useState<{ authenticated: boolean; deviceNamespace?: string }>()
  const [accountError, setAccountError] = useState('')
  const [recordingTake, setRecordingTake] = useState<Track>()
  const [analysisTake, setAnalysisTake] = useState(demo)
  const [recordingOpen, setRecordingOpen] = useState(false)
  const [sectionId, styleId] = useSyncExternalStore(subscribeToLocation, currentLocation).split('/')
  const [localVisited, setLocalVisited] = useState(sectionId !== 'library')
  const librarySelected = sectionId === 'library'
  const section = sections.find(item => item.id === sectionId)?.id ?? (workspace?.local === false ? 'recording' : 'analysis')
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/workspace', { signal: controller.signal }).then(response => {
      if (!response.ok) throw new Error()
      return response.json()
    }).then(setWorkspace).catch(() => {
      if (!controller.signal.aborted) setWorkspace({ local: true, library: false })
    })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!workspace || workspace.local || !workspace.accounts) return
    const controller = new AbortController()
    void fetch('/api/account/session', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : { authenticated: false })
      .then(setAccountSession)
      .catch(() => { if (!controller.signal.aborted) setAccountSession({ authenticated: false }) })
    return () => controller.abort()
  }, [workspace])
  const isRecording = section === 'recording'
  const isStudy = section === 'study'
  const harmony = isRecording && styleId === 'harmony'
  const recording = isRecording ? recordingTake : analysisTake
  const style = styles.find(item => item.id === styleId)
  function openAnalysisAudio(file: File) {
    setAnalysisTake(trackFromFile(file))
  }
  useEffect(() => {
    if (workspace?.local && !librarySelected) setLocalVisited(true)
  }, [workspace?.local, librarySelected])
  useEffect(() => {
    if (section !== 'recording') setRecordingOpen(false)
  }, [section])
  if (!workspace) return <main className="studio-shell"><p role="status">Opening Maestro…</p></main>
  const namespace = accountSession?.authenticated ? accountSession.deviceNamespace : undefined
  if (!workspace.local && workspace.accounts && !accountSession) {
    return <main className="studio-shell"><p role="status">Checking your Maestro account…</p></main>
  }
  if (!workspace.local && !namespace) {
    return <main className="studio-shell studio-shell-hosted"><OnlineLibrary local={false} accounts={workspace.accounts ?? false} /></main>
  }
  async function signOut() {
    setAccountError('')
    try {
      const response = await fetch('/api/account/logout', { method: 'POST' })
      if (!response.ok) throw new Error()
      window.location.reload()
    } catch {
      setAccountError('Sign-out could not finish. Try again.')
    }
  }
  return <>
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href={workspace.local ? '#analysis' : '#recording'} aria-label="Maestro Studio home"><span className="brand-icon"><AudioLines size={23} /></span> Maestro <span>Studio</span></a>
        {workspace.local ? <span className="local"><i /> Local workspace</span> :
          <button type="button" className="button plain hosted-signout" onClick={() => void signOut()}>Sign out</button>}
      </div>
    </header>
    <div className="studio-shell">
      <nav className="studio-nav" aria-label="Maestro sections">
        {sections.map(item => <a key={item.id} href={'#' + item.id} aria-current={!librarySelected && section === item.id ? 'page' : undefined}><item.icon size={17} /> {item.name}</a>)}
        <a href="#library" aria-current={librarySelected ? 'page' : undefined}><FolderOpen size={17} /> Private library</a>
      </nav>
      <main>
        {accountError && <p className="error" role="alert">{accountError}</p>}
        {librarySelected && (workspace.library ? <OnlineLibrary local={workspace.local} accounts={workspace.accounts ?? false} showAccountActions={workspace.local} /> :
          <section className="card library-local-entry" aria-labelledby="local-library-heading">
            <h2 id="local-library-heading"><FolderOpen size={20} /> Private library</h2>
            <p>Sign in to Maestro online to open your private recordings.</p>
            {hostedLibraryUrl && <a className="button open-file" href={hostedLibraryUrl} target="_blank" rel="noopener noreferrer">Open online library</a>}
          </section>)}
        {!workspace.local && !librarySelected && namespace && <AccountWorkspace namespace={namespace} section={section} />}
        {workspace.local && (localVisited || !librarySelected) && <div hidden={librarySelected}>
        <div hidden={isStudy} className={isRecording ? 'recording-layout' : undefined}>
          <div className="recording-workspace">
          <section className="project">
            <div>
              <div className="recording-label"><FileAudio size={15} /> Recording</div>
              <h1>{recording ? recording.name.replace(/\.[a-z\d]+$/i, '') : 'Recording'}</h1>
            </div>
            <div className="project-actions">
              <label className={'button ' + (isRecording ? 'plain' : 'open-file')}><FolderOpen size={17} /> Open audio
                <input type="file" accept={accept} onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) {
                    if (isRecording) {
                      setRecordingTake(trackFromFile(file))
                      window.location.hash = 'recording'
                    } else openAnalysisAudio(file)
                  }
                  event.target.value = ''
                }} />
              </label>
              {isRecording && <button className="button open-file" type="button" aria-haspopup="dialog" onClick={() => setRecordingOpen(true)}><FilePlus2 size={17} /> New file</button>}
            </div>
          </section>
          <div hidden={!isRecording}>
            {recordingTake
              ? <Studio key={recordingTake.id} recording={recordingTake} lane="Recording"
                paused={librarySelected || !isRecording || recordingOpen} showHarmony={harmony}
                onHarmony={() => { window.location.hash = 'recording/harmony' }} />
              : <div className="recording-analysis-actions">
                <button className="button action" type="button" disabled title="Open or record audio first"><Guitar size={17} /> Harmony analysis</button>
                <button className="button plain" type="button" disabled><AudioLines size={17} /> Melody analysis (future)</button>
              </div>}
          </div>
          <div hidden={section !== 'analysis'}>
            <Studio key={analysisTake.id} recording={analysisTake} lane="Analysis" paused={librarySelected || section !== 'analysis'}
              showAnalysis={!librarySelected && section === 'analysis'} />
          </div>
          </div>
          {isRecording && <RecordingLibrary selectedId={recordingTake?.id} open={(file, hasHarmony) => {
            setRecordingTake(trackFromFile(file))
            window.location.hash = hasHarmony ? 'recording/harmony' : 'recording'
          }} />}
        </div>
        {isStudy && <Study style={style} />}
        {isRecording && recordingOpen && <NewRecording close={() => setRecordingOpen(false)} destinationLabel="the local Recordings folder" save={async file => {
          const response = await fetch('/api/recordings', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Maestro-Local': '1',
              'X-Maestro-Recording-Name': encodeURIComponent(file.name),
            },
            body: file,
          })
          const result = await response.json()
          if (!response.ok) throw new Error(result.error || 'Could not save the recording.')
          setRecordingTake(trackFromFile(new File([file], result.name, { type: file.type, lastModified: result.lastModified })))
          setRecordingOpen(false)
          window.location.hash = 'recording'
        }} />}
        </div>}
      </main>
    </div>
  </>
}

function Studio({ recording, lane, paused, showAnalysis = false, showHarmony = false, onHarmony }: {
  recording: Track; lane: 'Recording' | 'Analysis'; paused: boolean; showAnalysis?: boolean; showHarmony?: boolean; onHarmony?: () => void
}) {
  const [arrangement, setArrangement] = useState(() => initialArrangement(recording, lane))
  const [transferBusy, setTransferBusy] = useState(false)
  const [transferStatus, setTransferStatus] = useState('')
  const [saveError, setSaveError] = useState(false)
  const [openedDraft, setOpenedDraft] = useState(false)
  const title = recording.name.replace(/\.[a-z\d]+$/i, '')
  const draftFile = useDraft(lane, recording.id, title, lane === 'Analysis' ? arrangement.chart : harmonyStarter, openedDraft)
  const [keyResult, setKeyResult] = useState<{ trackId: string; key: HarmonyKey | null }>()
  const [autoResult, setAutoResult] = useState<{ trackId: string; grid: EstimatedBeatGrid | null; error?: string }>()
  const [autoMessage, setAutoMessage] = useState('')
  const appliedAuto = useRef<typeof autoResult>(undefined)
  const writtenKey = useRef<typeof keyResult>(undefined)
  const openedHarmonyFile = useRef(false)
  const [alternate, setAlternate] = useState<Track>()
  const [guitar, setGuitar] = useState<File>()
  const [trackView, setTrackView] = useState<TrackView>('original')
  const guitarTrack = useMemo(() => guitar && { id: recording.id + ':guitar', name: guitar.name, file: guitar }, [recording.id, guitar])
  const track = (trackView === 'guitar' ? guitarTrack : trackView === 'isolated' ? alternate : recording) ?? recording
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [audioError, setAudioError] = useState('')
  const [analysisError, setAnalysisError] = useState('')
  const [results, setResults] = useState<Record<string, ChordEvent[]>>({})
  const [analyzing, setAnalyzing] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [cleaningError, setCleaningError] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [showRaw, setShowRaw] = useState(false)
  const attemptedAnalysis = useRef(new Set<string>())
  const [beatGrids, setBeatGrids] = useState<Record<string, EstimatedBeatGrid | null>>({})
  const waveform = useRef<HTMLDivElement>(null)
  const player = useRef<WaveSurfer | null>(null)
  const loopBounds = useRef<{ start: number; end: number } | null>(null)
  const trimRange = useRef(arrangement.playbackRange)
  const position = useRef(0)
  const chartInput = useRef<HTMLTextAreaElement>(null)
  const analysisRequest = useRef<AbortController | null>(null)
  const cleaningRequest = useRef<AbortController | null>(null)
  const taps = useRef<number[]>([])
  const listeningHeading = lane === 'Recording' ? 'recording-listen-heading' : 'analysis-listen-heading'
  const bounds = playbackBounds(arrangement.playbackRange, duration)
  const trimmed = bounds.start > 0 || bounds.end < duration

  useEffect(() => {
    if (showAnalysis || showHarmony) setOpenedDraft(true)
  }, [showAnalysis, showHarmony])

  useEffect(() => {
    if (!showHarmony || !draftFile.path) return
    let updated = draftFile.text
    if (!openedHarmonyFile.current) {
      openedHarmonyFile.current = true
      updated = prepareChordSheet(updated)
    }
    if (keyResult && writtenKey.current !== keyResult) {
      writtenKey.current = keyResult
      const existing = /^Sounding key \(estimate\):([^\r\n]*)/m.exec(updated)
      const key = keyResult.key
      const description = key ? key.note + ' ' + key.mode + (key.alternative
        ? ' (also consider ' + key.alternative.note + ' ' + key.alternative.mode + ')' : '')
        : 'Unclear from this recording'
      const line = 'Sounding key (estimate): ' + description
      if (!existing) updated = line + '\n\n' + updated
      else if (!existing[1].trim() || ['—', 'Unclear from this recording'].includes(existing[1].trim())) {
        updated = updated.replace(existing[0], line)
      }
    }
    if (updated !== draftFile.text) draftFile.update(updated)
  }, [showHarmony, draftFile.path, draftFile.text, keyResult])

  useEffect(() => {
    if (paused) player.current?.pause()
  }, [paused])

  useEffect(() => {
    try {
      localStorage.setItem(arrangementKey(recording, lane), JSON.stringify(arrangement))
      setSaveError(false)
    } catch {
      setSaveError(true)
    }
  }, [arrangement, recording, lane])

  useEffect(() => {
    if (!waveform.current) return
    const wave = WaveSurfer.create({
      container: waveform.current,
      ...waveAppearance,
    })
    player.current = wave
    setDuration(0)
    setPlaying(false)
    setAudioError('')
    let cancelled = false
    const url = track.file ? URL.createObjectURL(track.file) : '/api/demo/audio'
    wave.on('ready', seconds => {
      setDuration(seconds)
      if (position.current) wave.setTime(Math.min(position.current, seconds))
    })
    wave.on('timeupdate', seconds => {
      if (wave.isPlaying()) {
        const total = wave.getDuration()
        const range = playbackBounds(trimRange.current, total)
        const repeated = loopBounds.current
        if (repeated && seconds >= repeated.end) {
          wave.setTime(repeated.start)
          return
        }
        if (seconds < range.start) {
          wave.setTime(range.start)
          return
        }
        if (range.end < total && seconds >= range.end) {
          wave.pause()
          wave.setTime(range.end)
          return
        }
      }
      position.current = seconds
      setTime(seconds)
    })
    wave.on('play', () => setPlaying(true))
    wave.on('pause', () => setPlaying(false))
    wave.on('finish', () => {
      setPlaying(false)
      const bounds = loopBounds.current
      if (bounds) void wave.play(bounds.start).catch(() => setPlaying(false))
    })
    void wave.load(url).catch(() => {
      if (!cancelled) setAudioError('This browser could not play the recording. Try an MP3 or WAV.')
    })
    return () => {
      cancelled = true
      wave.destroy()
      player.current = null
      if (track.file) URL.revokeObjectURL(url)
    }
  }, [track])

  useEffect(() => () => {
    analysisRequest.current?.abort()
    cleaningRequest.current?.abort()
  }, [])

  async function analyze(target: Track, includeKey = false, includeBeats = false) {
    if (analysisRequest.current || cleaningRequest.current) return
    const controller = new AbortController()
    analysisRequest.current = controller
    setAnalyzing(true)
    setAnalysisError('')
    if (includeBeats) setAutoMessage('')
    try {
      const response = await processTrack('analyze', target, controller.signal, includeKey, includeBeats)
      const data = await response.json()
      setResults(previous => ({ ...previous, [target.id]: data.events }))
      if (includeKey) setKeyResult({ trackId: target.id, key: data.key ?? null })
      if (includeBeats) {
        if (lane === 'Analysis') setBeatGrids(previous => ({ ...previous, [target.id]: data.beatGrid ?? null }))
        else setAutoResult({ trackId: target.id, grid: data.beatGrid ?? null, error: data.beatError })
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setAnalysisError(error instanceof Error ? error.message : 'Analysis could not finish.')
      }
    } finally {
      if (!controller.signal.aborted) setAnalyzing(false)
      analysisRequest.current = null
    }
  }

  async function cleanNoise() {
    if (cleaningRequest.current || analysisRequest.current) return
    const controller = new AbortController()
    cleaningRequest.current = controller
    setCleaning(true)
    setCleaningError('')
    try {
      const response = await processTrack('isolate-guitar', recording, controller.signal)
      const wave = await response.blob()
      controller.signal.throwIfAborted()
      const title = recording.name.replace(/\.[a-z\d]+$/i, '')
      const file = new File([wave], title + ' - Guitar.wav', { type: 'audio/wav' })
      setGuitar(file)
      switchTrack('guitar')
      download(file, file.name)
    } catch (error) {
      if (!controller.signal.aborted) setCleaningError(error instanceof Error ? error.message : 'Guitar isolation could not finish.')
    } finally {
      if (!controller.signal.aborted) setCleaning(false)
      cleaningRequest.current = null
    }
  }

  useEffect(() => {
    if (showAnalysis && !analyzing && !cleaning && !attemptedAnalysis.current.has(track.id)) {
      attemptedAnalysis.current.add(track.id)
      void analyze(track, false, true)
    }
  }, [showAnalysis, track, analyzing, cleaning])

  const rawEvents = results[track.id] ?? emptyEvents
  const { rhythm } = arrangement
  const measure = measureLength(rhythm)
  const beatOne = rhythm.beatOne
  const grid = measure !== null && beatOne !== null && beatOne >= 0 && beatOne < duration ? { measure, beatOne } : null
  const currentMeasure = grid && time >= grid.beatOne ? Math.floor((time - grid.beatOne) / grid.measure) : null
  const eventKey = (event: ChordEvent) => JSON.stringify([track.id, event.time, event.label])
  const supplied = (event: ChordEvent) => track.id === demo.id ? tangosPassage.get(event.time) : undefined
  const falsetaStart = track.id === demo.id ? rawEvents.find(event => event.time >= tangosFalseta.start) : undefined
  const isFalsetaStart = (event: ChordEvent) => event === falsetaStart && event.time < tangosFalseta.end
  const labelFor = (event: ChordEvent) => arrangement.edits[eventKey(event)] ?? supplied(event)
    ?? (isFalsetaStart(event) ? tangosFalseta.label : basicChord(event.label))
  const draft = useMemo(() => {
    const keep = new Set<string>()
    const labeled = rawEvents.map(event => {
      const label = labelFor(event)
      if (arrangement.edits[eventKey(event)] !== undefined || supplied(event) !== undefined || isFalsetaStart(event)) keep.add(event.id)
      return { ...event, label }
    })
    const hidden = chordDraft(labeled, keep)
    if (track.id === demo.id) {
      for (const event of rawEvents) {
        const inFalseta = event.time > tangosFalseta.start && event.time < tangosFalseta.end
        if ((tangosPassingNotes.has(event.time) || inFalseta) && !keep.has(event.id)) hidden.add(event.id)
      }
    }
    let previousLabel: string | undefined
    for (const event of labeled) {
      if (hidden.has(event.id)) continue
      if (event.label === previousLabel && !keep.has(event.id)) hidden.add(event.id)
      else previousLabel = event.label
    }
    return hidden
  }, [rawEvents, arrangement.edits, track.id])
  const events = showRaw ? rawEvents : rawEvents.filter(event => !draft.has(event.id))
  let activeIndex = events.length - 1
  while (activeIndex >= 0 && events[activeIndex].time > time) activeIndex--
  const active = events[activeIndex]
  const selected = events.find(event => event.id === selectedId)
  const capo = arrangement.capo
  const capoEntry = /^Capo:[ \t]*([^\r\n]*)/mi.exec(draftFile.text)
  const soundingKey = /^Sounding key \(estimate\):([^\r\n]*)/m.exec(draftFile.text)?.[1].trim()
  const recordingFret = /^Fret (\d{1,2})$/i.exec(capoEntry?.[1].trim() ?? '')
  const recordingCapo = /^No capo$/i.test(capoEntry?.[1].trim() ?? '') ? 0
    : recordingFret && fretOptions.includes(Number(recordingFret[1])) ? Number(recordingFret[1]) : null
  const recordingKeyShape = soundingKey ? keyShape(soundingKey, recordingCapo) : null
  const activeShape = active ? shape(showRaw ? active.label : labelFor(active), capo) : '—'
  const estimatedGrid = beatGrids[track.id] ?? null
  const analysisSheet = useMemo(() => {
    if (!showAnalysis || !rawEvents.length) return null
    const timing = analysisTiming(estimatedGrid, rhythm, duration || estimatedGrid?.duration || 0)
    if (!timing) return null
    const beatCount = rhythm.beats ?? 4
    if (!Number.isInteger(beatCount) || beatCount < 1 || beatCount > 16) return null
    const meter = ([2, 3, 4].includes(beatCount) ? beatCount + '/4' : beatCount === 6 ? '6/8' : beatCount + '-beat') as Meter
    const chords = rawEvents.filter(event => !draft.has(event.id)).map(event => ({ ...event, label: labelFor(event) }))
    const { bars, times, beatOne } = placeChords(chords, timing, beatCount, capo, rhythm.beatOne === null)
    return { text: formatChordSection('Compás sheet', meter, bars), timing: { bpm: timing.bpm, times, beatOne, metronome: false } }
  }, [showAnalysis, rawEvents, draft, estimatedGrid, rhythm, duration, capo])
  const playbackGrid = useMemo(() => readPlaybackGrid(draftFile.text), [draftFile.text])
  const activeBeat = showHarmony && playing ? playbackBeat(playbackGrid, time) : null

  useEffect(() => {
    if (!showHarmony || !draftFile.path || draftFile.status === 'Resolve both edits'
      || !autoResult || autoResult === appliedAuto.current || autoResult.trackId !== track.id) return
    appliedAuto.current = autoResult
    const metronome = playbackGrid?.metronome && playbackGrid.times && duration > 0
      ? { bpm: playbackGrid.bpm, times: playbackGrid.times, duration } : null
    const timing = metronome ?? autoResult.grid
    if (!timing) {
      setAutoMessage(autoResult.error ?? 'Could not estimate a steady beat from this take. The chart is unchanged.')
      return
    }

    const meter = readChordSheet(draftFile.text).find(section => section.name.toLowerCase() === 'intro')?.meter ?? '4/4'
    const filtered = rawEvents.filter(event => !draft.has(event.id)).map(event => ({ ...event, label: labelFor(event) }))
    const { bars, beatOne, times } = placeChords(filtered, timing, beatsInMeter(meter), recordingCapo)
    if (!bars.some(Boolean)) {
      setAutoMessage('No usable chords landed on the estimated beats. The chart is unchanged.')
      return
    }
    const gridLabel = `Beat grid (estimate): ${timing.bpm} BPM · beat 1 at ${timecode(beatOne, true)}` + (metronome ? ' · metronome clicks' : '')
    const notes = gridLabel + (recordingCapo === null ? ' · sounding chords (capo unspecified)' : '')
    draftFile.update(current => {
      const updated = fillIntro(current, meter, bars)
      if (metronome) return updated
      const line = /^Beat grid \(estimate\):[^\r\n]*/m
      return writeBeatTimes(line.test(updated) ? updated.replace(line, notes) : notes + '\n' + updated, times)
    })
    setAutoMessage(gridLabel + (recordingCapo === null ? ' · sounding chords' : '') + ` · ${bars.length} compases in the estimate`)
  }, [autoResult, draft, rawEvents, track.id, showHarmony, draftFile.path, draftFile.status, draftFile.text, recordingCapo, playbackGrid, duration])

  function seek(seconds: number) {
    player.current?.setTime(Math.min(Math.max(0, seconds), duration))
  }

  function togglePlay() {
    const wave = player.current
    if (!wave) return
    const range = loopBounds.current ?? bounds
    const cursor = wave.getCurrentTime()
    if (!wave.isPlaying() && (cursor < range.start || cursor >= range.end)) seek(range.start)
    void wave.playPause().catch(() => setAudioError('Playback could not start.'))
  }

  function toggleLoop() {
    if (loop) {
      loopBounds.current = null
      setLoop(false)
      return
    }
    const compasStart = grid && currentMeasure !== null ? grid.beatOne + currentMeasure * grid.measure : null
    const sourceStart = compasStart ?? active?.time ?? time
    const start = Math.max(bounds.start, sourceStart)
    const end = Math.min(bounds.end, compasStart !== null && grid
      ? compasStart + grid.measure
      : Math.max(sourceStart + 2, events[activeIndex + 1]?.time ?? sourceStart + 8))
    if (end <= start && !trimmed) return
    loopBounds.current = end > start ? { start, end } : bounds
    setLoop(true)
  }

  function setPlaybackRange(range: PlaybackRange) {
    trimRange.current = range
    loopBounds.current = null
    setLoop(false)
    const wave = player.current
    if (wave?.isPlaying()) {
      const current = wave.getCurrentTime()
      const updated = playbackBounds(range, duration)
      if (current < updated.start || current >= updated.end) {
        wave.pause()
        seek(Math.max(updated.start, Math.min(current, updated.end)))
      }
    }
    setArrangement(previous => ({ ...previous, playbackRange: range }))
  }

  function selectEvent(event: ChordEvent) {
    if (loop) {
      loopBounds.current = null
      setLoop(false)
    }
    setSelectedId(event.id)
    seek(event.time)
  }

  function switchTrack(view: TrackView) {
    if (view === trackView) return
    loopBounds.current = null
    setLoop(false)
    setSelectedId(undefined)
    setAnalysisError('')
    setTrackView(view)
  }

  function saveChord(event: ChordEvent, value: string) {
    const key = eventKey(event)
    setArrangement(previous => {
      const edits = { ...previous.edits }
      if (!value) delete edits[key]
      else edits[key] = value
      return { ...previous, edits }
    })
  }

  function updateRhythm(update: Partial<Rhythm>) {
    loopBounds.current = null
    setLoop(false)
    setArrangement(previous => ({ ...previous, rhythm: { ...previous.rhythm, ...update } }))
  }

  function tapTempo() {
    const now = performance.now()
    const previousTap = taps.current.at(-1)
    if (previousTap !== undefined && now - previousTap < 166) return
    if (previousTap === undefined || now - previousTap > 3000) taps.current = []
    taps.current = [...taps.current.slice(-5), now]
    const intervals = taps.current.slice(1).map((tap, index) => tap - taps.current[index]).sort((a, b) => a - b)
    if (intervals.length < 2) return
    const midpoint = Math.floor(intervals.length / 2)
    const median = intervals.length % 2 ? intervals[midpoint] : (intervals[midpoint - 1] + intervals[midpoint]) / 2
    updateRhythm({ bpm: Math.min(360, Math.max(20, Math.round(60000 / median))) })
  }

  function insertChord() {
    const input = chartInput.current
    if (!input || activeShape === '—') return
    const { selectionStart, selectionEnd } = input
    draftFile.update(draftFile.text.slice(0, selectionStart) + activeShape + draftFile.text.slice(selectionEnd))
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(selectionStart + activeShape.length, selectionStart + activeShape.length)
    })
  }

  function exportChart() {
    const capoLine = capo === null ? 'Capo: unspecified' : capo === 0 ? 'No capo' : 'Capo: fret ' + capo
    const file = new Blob([title + '\n' + capoLine + '\n\n' + draftFile.text + '\n'], { type: 'text/plain;charset=utf-8' })
    download(file, title + ' - chart.txt')
  }

  async function transferArrangement(operation: 'export' | 'import', file?: File) {
    setTransferBusy(true)
    setTransferStatus('')
    try {
      if (file && file.size > arrangementLimit) throw new Error('Choose a Maestro arrangement under 1 MB.')
      const audio = recording.file ?? (await fetch('/api/demo/audio').then(response => {
        if (!response.ok) throw new Error('The original audio is unavailable.')
        return response.blob()
      }))
      if (!audio) throw new Error('The original audio is unavailable.')
      const sha256 = await audioFingerprint(audio)
      if (operation === 'export') {
        const document = arrangementDocument(lane, { id: recording.id, name: recording.name, sha256 },
          { ...arrangement, capo: lane === 'Recording' ? recordingCapo : capo }, draftFile.text)
        const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' })
        if (blob.size > arrangementLimit) throw new Error('This arrangement exceeds 1 MB.')
        download(blob, title + '.maestro.json')
        setTransferStatus('Arrangement exported. Keep it with the original audio.')
      } else if (file) {
        const imported = parseArrangement(await file.text(), lane, sha256, recording.id)
        if (!window.confirm('Replace this chart and its arrangement settings with the imported version?')) return
        setArrangement(imported)
        draftFile.update(imported.chart)
        setTransferStatus('Arrangement loaded.')
      }
    } catch (error) {
      setTransferStatus(error instanceof SyntaxError ? 'Choose a valid Maestro arrangement file.'
        : error instanceof Error ? error.message : 'The arrangement could not be transferred.')
    } finally {
      setTransferBusy(false)
    }
  }

  const transferDisabled = !draftFile.path || draftFile.status === 'Resolve both edits' || transferBusy
  const arrangementActions = <>
    <button className="button plain" disabled={transferDisabled} onClick={() => void transferArrangement('export')}>Export arrangement</button>
    <label className="button plain">Import arrangement
      <input type="file" accept=".json,application/json" disabled={transferDisabled} onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void transferArrangement('import', file)
      }} />
    </label>
  </>
  const arrangementStatus = transferStatus && <p role="status">{transferStatus}</p>

  return <>
    <section className="card listening" aria-labelledby={listeningHeading}>
      <div className="card-header">
        <h2 id={listeningHeading}><Waves size={19} /> Listen</h2>
        <div className="tracks" aria-label="Recording tracks">
          <button className={trackView === 'original' ? 'active' : ''} disabled={analyzing} aria-pressed={trackView === 'original'} onClick={() => switchTrack('original')}>Original</button>
          {guitar && <button className={trackView === 'guitar' ? 'active' : ''} disabled={analyzing} aria-pressed={trackView === 'guitar'} onClick={() => switchTrack('guitar')}>Guitar</button>}
          {alternate && <button className={trackView === 'isolated' ? 'active' : ''} disabled={analyzing} title={alternate.name} aria-pressed={trackView === 'isolated'} onClick={() => switchTrack('isolated')}>Isolated</button>}
          <label className={analyzing ? 'disabled' : ''} title="Import an isolated track exported from the same start point"><Plus size={15} /> {alternate ? 'Replace track' : 'Add isolated track'}
            <input type="file" accept={accept} disabled={analyzing} onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (!file) return
              setAlternate(trackFromFile(file))
              switchTrack('isolated')
            }} />
          </label>
          {guitar
            ? <button type="button" onClick={() => download(guitar, guitar.name)}><Download size={15} /> Save guitar WAV</button>
            : <button type="button" disabled={analyzing || cleaning} onClick={() => void cleanNoise()} title="Isolate guitar from the original recording">{cleaning ? 'Isolating guitar…' : 'Noise cleaning'}</button>}
        </div>
      </div>
      {cleaning && <p className="analysis-message" role="status">Separating guitar on this Mac…</p>}
      {cleaningError && <p className="analysis-message error" role="alert">{cleaningError}</p>}
      <div className="wave-area">
        <div className="wave-track">
          <div className="wave" ref={waveform} aria-label="Audio waveform" />
          {trimmed && <div className="wave-trim" aria-hidden="true">
            {bounds.start > 0 && <span className="trim-before" style={{ width: (bounds.start / duration) * 100 + '%' }} />}
            {bounds.end < duration && <span className="trim-after" style={{ width: (1 - bounds.end / duration) * 100 + '%' }} />}
          </div>}
        </div>
        {!duration && !audioError && <p className="wave-status" role="status">Loading audio…</p>}
        {audioError && <p className="wave-status error" role="alert">{audioError}</p>}
        {showAnalysis && duration > 0 && events.length > 0 && <div className="chord-markers" aria-hidden="true">
          {events.filter(event => event.time < duration).map(event => (
            <i key={event.id} className={event === active ? 'current' : ''} style={{ left: (event.time / duration) * 100 + '%' }} />
          ))}
          {beatOne !== null && beatOne < duration && <i className="current" style={{ left: (beatOne / duration) * 100 + '%' }} />}
        </div>}
        <div className="ticks" aria-hidden="true">
          {[0, 0.25, 0.5, 0.75, 1].map(fraction => <span key={fraction}>{timecode(duration * fraction)}</span>)}
        </div>
      </div>
      <div className="transport">
        <div className="transport-controls">
          <button className="icon-button" disabled={!duration} onClick={() => seek(time - 5)} aria-label="Back five seconds"><ChevronLeft size={20} /></button>
          <button className="play" disabled={!duration} aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay}>{playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
          <button className="icon-button" disabled={!duration} onClick={() => seek(time + 5)} aria-label="Forward five seconds"><ChevronRight size={20} /></button>
          <span className="time"><b>{timecode(time)}</b> <span>/</span> {timecode(duration)}</span>
        </div>
        <button className={'button loop ' + (loop ? 'enabled' : '')} type="button" disabled={!duration} aria-pressed={loop} onClick={toggleLoop}>
          <Repeat2 size={17} /> {loop && loopBounds.current ? `${timecode(loopBounds.current.start)}–${timecode(loopBounds.current.end)}` : currentMeasure !== null ? 'Loop compás' : 'Loop passage'}
        </button>
      </div>
      <div className="playback-range" aria-label="Playback range">
        <span><strong>Playback range</strong> <span className="range-times">{timecode(bounds.start, true)}–{timecode(bounds.end, true)}</span></span>
        <div>
          <button className="button plain" type="button" disabled={!duration || time >= bounds.end}
            onClick={() => setPlaybackRange({ start: time, end: arrangement.playbackRange.end })}>Set start here</button>
          <button className="button plain" type="button" disabled={!duration || time <= bounds.start}
            onClick={() => setPlaybackRange({ start: bounds.start, end: time >= duration ? null : time })}>Set end here</button>
          <button className="button plain" type="button" disabled={!arrangement.playbackRange.start && arrangement.playbackRange.end === null}
            onClick={() => setPlaybackRange({ start: 0, end: null })}>Reset range</button>
        </div>
      </div>
    </section>
    {onHarmony && !showHarmony && <div className="recording-analysis-actions">
      <button className="button action" type="button" disabled={analyzing || cleaning} onClick={() => {
        if (keyResult?.trackId !== track.id || !keyResult.key) void analyze(track, true)
        onHarmony()
      }}><Guitar size={17} /> Harmony analysis</button>
      <button className="button plain" type="button" disabled><AudioLines size={17} /> Melody analysis (future)</button>
    </div>}
    {showHarmony && <section className="card chart harmony-editor" aria-labelledby="harmony-heading">
      <div className="card-header">
        <h2 id="harmony-heading"><Guitar size={19} /> Harmony editor</h2>
        <div className="project-actions">
          <a className="button plain" href="#recording">Back to Recording</a>
          {arrangementActions}
          <button className="button action" type="button" disabled={!draftFile.path || draftFile.status === 'Resolve both edits'}
            onClick={draftFile.save}>Save harmony</button>
        </div>
      </div>
      {arrangementStatus}
      {analyzing && <p role="status">Analyzing harmony…</p>}
      {analysisError && <p role="alert" className="error">{analysisError}</p>}
      <div className="harmony-tools">
        <CapoSelect id="recording-capo" value={recordingCapo} disabled={!draftFile.path} onChange={fret => {
          const entry = 'Capo: ' + (fret === null ? 'Unspecified' : fret === 0 ? 'No capo' : 'Fret ' + fret)
          draftFile.update(capoEntry ? draftFile.text.replace(capoEntry[0], entry) : entry + '\n' + draftFile.text)
        }} />
        {recordingKeyShape
          ? <><span><strong>Key shape (estimate): {recordingKeyShape}</strong></span>
            {recordingCapo !== 0 && <span>Sounding key: {soundingKey}</span>}</>
          : soundingKey && <span>Sounding key (estimate): {soundingKey}</span>}
        <button className="button action" type="button" disabled={!draftFile.path || analyzing || cleaning || draftFile.status === 'Resolve both edits'}
          onClick={() => void analyze(track, true, true)}><ScanLine size={16} /> Auto Analyse</button>
      </div>
      {autoMessage && <p role="status">{autoMessage}</p>}
      {draftFile.path && draftFile.status !== 'Resolve both edits' && <ChordSheet text={draftFile.text} update={draftFile.update} activeBeat={activeBeat} />}
      <details className="harmony-notes" open={draftFile.status === 'Resolve both edits' ? true : undefined}>
        <summary>Edit Markdown notes</summary>
        <textarea value={draftFile.text} aria-label="Editable harmony notes" spellCheck={false}
          disabled={!draftFile.path} placeholder="Write your harmony notes here…" onChange={event => draftFile.update(event.target.value)} />
      </details>
      <DraftStatus draft={draftFile} />
    </section>}
    {showAnalysis && <div className="workspace">
      <section className="card analysis" aria-labelledby="analysis-heading">
        <div className="card-header">
          <h2 id="analysis-heading"><Guitar size={20} /> Chord timeline</h2>
          <button className="button action" type="button" onClick={() => void analyze(track, false, true)} disabled={analyzing || cleaning}><ScanLine size={17} /> {analyzing ? 'Analyzing…' : events.length ? 'Reanalyze' : 'Analyze chords'}</button>
        </div>
        <div className="analysis-options">
          <CapoSelect id="capo" value={capo} onChange={fret => setArrangement(previous => ({ ...previous, capo: fret }))} />
        </div>
        <div className="rhythm">
          <div className="rhythm-fields">
            <label>BPM <input type="number" min={20} max={360} step="any" value={rhythm.bpm ?? ''} placeholder={estimatedGrid ? String(estimatedGrid.bpm) : '—'} onChange={event => updateRhythm({ bpm: event.target.valueAsNumber || null })} /></label>
            <button type="button" className="button plain" onClick={tapTempo}>Tap tempo</button>
            <label>Beats / compás <input type="number" min={1} max={16} value={rhythm.beats ?? ''} placeholder="4" onChange={event => updateRhythm({ beats: event.target.valueAsNumber || null })} /></label>
            <button type="button" className="button plain" disabled={!duration} onClick={() => updateRhythm({ beatOne: Math.round(time * 100) / 100 })}>Set beat 1 here</button>
            {beatOne !== null && <button type="button" className="button plain" title="Clear beat 1" onClick={() => updateRhythm({ beatOne: null })}>Clear {timecode(beatOne, true)}</button>}
          </div>
          <p>{grid
            ? currentMeasure === null ? `Beat 1 at ${timecode(grid.beatOne, true)}` : `Compás ${currentMeasure + 1} · beat 1 at ${timecode(grid.beatOne, true)}`
            : analysisSheet
              ? `${analysisSheet.timing.bpm} BPM · beat 1 at ${timecode(analysisSheet.timing.beatOne, true)}`
              : 'Enter BPM or tap the tempo if the beat tracker cannot find a grid.'}</p>
        </div>
        {analysisError && <p className="error analysis-message" role="alert">{analysisError}</p>}
        {analyzing && !events.length && <p className="analysis-message" role="status">Chordino is analyzing this track on your Mac.</p>}
        {!analyzing && !events.length && !analysisError && <p className="analysis-message">Run Chordino to find chord changes in this track.</p>}
        {analysisSheet && <ChordSheet text={analysisSheet.text} activeBeat={playing ? playbackBeat(analysisSheet.timing, time) : null} />}
        {events.length > 0 && <details className="analysis-event-details">
          <summary>Review and edit chord events</summary>
          <label className="analysis-options">
            <input type="checkbox" checked={showRaw} onChange={event => {
              setShowRaw(event.target.checked)
              setSelectedId(undefined)
            }} /> Raw estimates
          </label>
          <div className="table-scroll">
          <table>
            <thead><tr><th>Time</th><th>Guitar shape</th><th>Sounding</th></tr></thead>
            <tbody>{events.map((event, index) => {
              const label = showRaw ? event.label : labelFor(event)
              const corrected = label !== event.label
              const manual = arrangement.edits[eventKey(event)] !== undefined
              const short = (events[index + 1]?.time ?? duration) - event.time < (rhythm.bpm ? 60 / rhythm.bpm : 1)
              const bar = grid && Math.floor((event.time - grid.beatOne) / grid.measure)
              const previousBar = grid && index > 0 ? Math.floor((events[index - 1].time - grid.beatOne) / grid.measure) : null
              const startOfGroup = grid && bar !== null && (previousBar === null || (bar >= 0 && previousBar !== bar))
              return <Fragment key={event.id}>
              {startOfGroup && <tr className="measure-row"><td colSpan={3}>
                {bar < 0 ? 'Before beat 1' : `Compás ${bar + 1}`}
              </td></tr>}
              <tr className={active === event ? 'current' : ''}>
                <td><button className="seek" onClick={() => selectEvent(event)} aria-label={`Seek to ${timecode(event.time, true)} and review ${pretty(label)}`}>{timecode(event.time, true)}</button></td>
                <td><button type="button" className={'chord ' + (selected === event ? 'selected' : '')} onClick={() => selectEvent(event)} aria-label={`Edit chord at ${timecode(event.time, true)}`}>{pretty(shape(label, capo))}</button></td>
                <td>{pretty(label)} {' '}
                  {showRaw
                    ? draft.has(event.id) && <span className="review">Grouped in draft</span>
                    : manual ? <span className="edited">{corrected ? 'Edited' : 'Confirmed'}</span>
                    : supplied(event) ? <span className="edited" title="Pedro’s chord. Estimated change time.">Timing draft</span>
                    : isFalsetaStart(event) ? <span className="edited" title="Suggested backing chord. Passage boundaries are estimates.">Falseta / cierre</span>
                    : short && label !== 'N' && <span className="review" title="Brief estimate. Check the accompaniment before treating it as a chord change.">Review</span>}
                </td>
              </tr>
              </Fragment>
            })}</tbody>
          </table>
          </div>
          {selected && <ChordEditor key={eventKey(selected)} event={selected} current={labelFor(selected)} save={value => saveChord(selected, value)} />}
        </details>}
      </section>
      <section className="card chart" aria-labelledby="chart-heading">
        <div className="card-header">
          <h2 id="chart-heading"><ListMusic size={19} /> Song chart</h2>
          <div className="project-actions">
            {arrangementActions}
            <button className="button plain export" onClick={exportChart} disabled={!draftFile.text.trim()}><Download size={16} /> Export TXT</button>
          </div>
        </div>
        {arrangementStatus}
        <p>Paste your Spanish lyrics, then place guitar shapes on the line above.</p>
        <textarea ref={chartInput} value={draftFile.text} aria-label="Editable song chart" spellCheck={false}
          disabled={!draftFile.path} placeholder={'[Letra]\nEscribe o pega la letra aquí'} onChange={event => draftFile.update(event.target.value)} />
        <div className="chart-footer">
          <span role={saveError ? 'alert' : undefined}>{saveError ? 'Capo and rhythm settings could not be saved in this browser.' : 'Chords can be placed above the lyrics.'}</span>
          <button className="button plain" disabled={activeShape === '—' || !draftFile.path} onClick={insertChord}><Plus size={16} /> Insert {activeShape === '—' ? 'shape' : pretty(activeShape)}</button>
        </div>
        <DraftStatus draft={draftFile} />
      </section>
    </div>}
    <div className="workspace-note"><Layers size={15} /> Use a track with the same start time to compare isolated audio against the original.</div>
  </>
}

function CapoSelect({ id, value, disabled, onChange }: {
  id: string; value: number | null; disabled?: boolean; onChange: (fret: number | null) => void
}) {
  return <>
    <label htmlFor={id}>Capo</label>
    <select id={id} value={value ?? ''} disabled={disabled} onChange={event => {
      const selected = event.target.value
      onChange(selected === '' ? null : Number(selected))
    }}>
      <option value="">Unspecified</option>
      <option value={0}>No capo</option>
      {fretOptions.map(fret => <option key={fret} value={fret}>Fret {fret}</option>)}
    </select>
  </>
}

function DraftStatus({ draft }: { draft: ReturnType<typeof useDraft> }) {
  return <div className="draft-status">
    {draft.path && <span>{draft.path}</span>}
    <span role={draft.error ? 'alert' : 'status'} className={draft.error ? 'error' : undefined}>
      {draft.error || (draft.status === 'Resolve both edits' ? 'Both editors changed these lines. Keep the text you want and remove the conflict markers to save.' : draft.status)}
    </span>
  </div>
}

function ChordEditor({ event, current, save }: { event: ChordEvent; current: string; save: (label: string) => void }) {
  const [value, setValue] = useState(current)
  const [error, setError] = useState('')
  function submit(form: FormEvent) {
    form.preventDefault()
    const label = value.trim().replaceAll('♯', '#').replaceAll('♭', 'b')
    if (!/^(?:N|[A-G][#b]?(?:[^\s/]*)((?:\/[A-G][#b]?)?))$/.test(label)) {
      setError('Use a chord name such as Am, D7, or C/E. Enter N for no chord.')
      return
    }
    setError('')
    setValue(label)
    save(label)
  }
  return <form className="editor" onSubmit={submit}>
    <label htmlFor="chord-edit">Sounding chord at {timecode(event.time, true)}</label>
    <div>
      <input id="chord-edit" value={value} maxLength={24} onChange={e => setValue(e.target.value)} />
      <button className="button action" type="submit">Save chord</button>
      {current !== event.label && <button className="button plain" type="button" onClick={() => {
        setError('')
        setValue(event.label)
        save(event.label)
      }}>Restore estimate</button>}
    </div>
    {error && <span className="error" role="alert">{error}</span>}
  </form>
}

createRoot(document.getElementById('root')!).render(<App />)
