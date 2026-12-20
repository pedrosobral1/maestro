import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { BookOpen, FileAudio, FilePlus2, FolderOpen, Mic, Plus, Waves } from 'lucide-react'
import WaveSurfer from 'wavesurfer.js'
import { NewRecording } from './NewRecording'
import { ChordSheet } from './ChordSheet'
import { HostedHarmony } from './HostedHarmony'
import type { Destination } from './deviceStorage'
import type { StorageChart, StorageNotebook, StorageRecording, StorageStudyItem } from './storageAdapters'
import { getStorageAdapter } from './storageAdapters'
import { splitBeatTimes } from './playbackGrid'
import { recordingLabels } from './recordingNames'
import { waveAppearance } from './wave'
import './style.css'

export function AccountWorkspace({ namespace, section, analysis }: {
  namespace: string; section: 'recording' | 'analysis' | 'study'; analysis?: boolean
}) {
  if (section === 'recording') return <HostedRecording namespace={namespace} analysis={analysis} />
  if (section === 'study') return <HostedStudy namespace={namespace} />
  return <section className="card future-card"><h1>Analysis</h1><h2>Harmony Analysis</h2><p>{analysis
    ? <>Open a recording in <a href="#recording">Recording</a> and choose Analyse harmony.</>
    : 'Coming soon'}</p></section>
}

function RecordingPlayer({ url }: { url: string }) {
  const container = useRef<HTMLDivElement>(null)
  const media = useRef<HTMLAudioElement>(null)
  const [showWave, setShowWave] = useState(true)
  useEffect(() => {
    if (!container.current || !media.current) return
    const wave = WaveSurfer.create({
      container: container.current,
      media: media.current,
      url,
      ...waveAppearance,
    })
    const unsubscribe = wave.on('error', () => setShowWave(false))
    return () => { unsubscribe(); wave.destroy() }
  }, [url])
  return <>
    <div className="wave-area" hidden={!showWave}><div className="wave" ref={container} /></div>
    <div className="transport"><audio ref={media} controls preload="metadata" src={url} aria-label="Recording playback" /></div>
  </>
}

function HostedRecording({ namespace, analysis }: { namespace: string; analysis?: boolean }) {
  const [destination, setDestination] = useState<Destination | ''>('')
  const [recordings, setRecordings] = useState<StorageRecording[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [audioUrl, setAudioUrl] = useState('')
  const [chart, setChart] = useState<StorageChart>({ lane: 'Recording', revision: 0, chart: '', settings: {} })
  const [busy, setBusy] = useState(false)
  const [recordingOpen, setRecordingOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [upload, setUpload] = useState<{ name: string; sent: number; total: number; started: number } | null>(null)
  const [failedFile, setFailedFile] = useState<File | null>(null)
  const originalName = recordings.find(file => file.id === selectedId)?.name
  const labels = recordingLabels(recordings)
  const title = labels.get(selectedId)
  const { notes, marker } = splitBeatTimes(chart.chart)
  const adapter = destination ? getStorageAdapter(destination, namespace) : null

  async function refresh(target: Destination) {
    setRecordings(await getStorageAdapter(target, namespace).listRecordings())
  }
  useEffect(() => {
    if (!destination) return
    setSelectedId(''); setAudioUrl(''); setMessage('')
    void refresh(destination).catch(cause => setMessage(cause instanceof Error ? cause.message : 'Could not load recordings.'))
  }, [destination, namespace])
  useEffect(() => () => { if (audioUrl.startsWith('blob:')) URL.revokeObjectURL(audioUrl) }, [audioUrl])

  useEffect(() => {
    if (!upload) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [upload !== null])

  async function saveAudio(file: File) {
    if (!destination) throw new Error('Choose where to save this recording first.')
    setBusy(true); setMessage(''); setFailedFile(null)
    const started = Date.now()
    if (destination === 'cloud') setUpload({ name: file.name, sent: 0, total: file.size, started })
    try {
      const id = await getStorageAdapter(destination, namespace).saveRecording(file,
        progress => setUpload({ name: file.name, ...progress, started }))
      setUpload(null)
      await refresh(destination)
      const opened = await openRecording(id, destination)
      setRecordingOpen(false)
      if (opened) setMessage('Saved to ' + getStorageAdapter(destination, namespace).label + '.')
    } catch (cause) {
      setFailedFile(file)
      throw cause
    } finally { setBusy(false); setUpload(null) }
  }

  async function openRecording(id: string, target = destination) {
    if (!target) return
    setBusy(true); setMessage('')
    try {
      const opened = await getStorageAdapter(target, namespace).openRecording(id)
      setAudioUrl(opened.url)
      setChart(opened.chart)
      setSelectedId(id)
      return true
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'Could not open this recording.')
      return false
    } finally { setBusy(false) }
  }

  async function importAudio(file?: File) {
    if (!file) return
    try { await saveAudio(file) } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'Could not save this recording.')
    }
  }

  async function persistChart() {
    if (!selectedId || !destination) return
    setBusy(true); setMessage('')
    try {
      const saved = await adapter?.saveChart(selectedId, chart)
      if (saved) setChart(saved)
      setMessage('Chart saved with this recording.')
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'Could not save the chart.') }
    finally { setBusy(false) }
  }

  return <div className={destination ? 'recording-layout' : undefined}>
    <div className="recording-workspace">
    <div className="project hosted-recording-header"><div><div className="recording-label"><Mic size={15} /> Recording</div><h1 className={title ? 'recording-title' : undefined}>{title || 'Your recordings'}</h1></div>
      <div className="project-actions">
        <label className="storage-select"><span>Save location</span><select value={destination} disabled={busy} onChange={event => setDestination(event.target.value as Destination | '')}>
          <option value="">Choose…</option><option value="device">This device</option><option value="cloud">Maestro cloud library</option>
        </select></label>
        <label className={'button plain' + (!destination || busy ? ' disabled' : '')}><FolderOpen size={16} /> Open audio
          <input type="file" accept="audio/*,.wav,.mp3,.m4a,.aiff,.flac,.ogg" disabled={!destination || busy} onChange={event => {
            const file = event.target.files?.[0]; event.target.value = ''; if (file) void importAudio(file)
          }} />
        </label>
        <button type="button" className="button open-file" disabled={!destination || busy} aria-haspopup="dialog" onClick={() => setRecordingOpen(true)}><FilePlus2 size={17} /> New file</button>
      </div>
    </div>
    {!analysis && <section className="card future-card" aria-labelledby="recording-harmony-heading">
      <h2 id="recording-harmony-heading">Harmony Analysis</h2>
      <p>Coming soon</p>
    </section>}
    {audioUrl && <>
      <section className="card" aria-labelledby="account-listen-heading">
        <div className="card-header"><h2 id="account-listen-heading"><Waves size={19} /> Listen</h2>
          <button type="button" className="button plain" disabled={busy} onClick={() => void adapter?.exportRecording(selectedId).catch(cause => setMessage(cause instanceof Error ? cause.message : 'Could not download this recording.'))}>Download audio</button>
        </div>
        <RecordingPlayer key={audioUrl} url={audioUrl} />
      </section>
      <section className="card hosted-recording-detail" aria-labelledby="account-chart-heading">
        <h2 id="account-chart-heading">Harmony chart</h2>
        <HostedHarmony key={destination + ':' + selectedId} fileId={selectedId} chart={chart.chart} enabled={Boolean(analysis)} disabled={busy}
          deviceAudio={destination === 'device' ? { url: audioUrl, name: originalName ?? '' } : undefined}
          update={value => setChart(previous => ({ ...previous, chart: value }))} />
        <label className="hosted-chart-label"><textarea aria-label="Harmony chart" value={notes} disabled={busy} onChange={event => {
          const value = event.target.value
          setChart(previous => ({ ...previous, chart: marker ? marker + '\n' + value : value }))
        }} placeholder="Add your chord chart…" /></label>
        {chart.chart && <ChordSheet text={chart.chart} activeBeat={null} update={busy ? undefined : value => setChart(previous => ({ ...previous, chart: value }))} />}
        <button type="button" className="button action" disabled={busy} onClick={() => void persistChart()}>Save chart</button>
      </section>
    </>}
    {!audioUrl && <p className="storage-note">{destination ? 'Open or select a recording.' : 'Choose where to open and save recordings.'}</p>}
    {upload && <UploadStatus {...upload} />}
    {message && <p role="status" className="library-message">{message}</p>}
    {failedFile && !busy && <button className="button plain" onClick={() => void importAudio(failedFile)}>Try again: {failedFile.name}</button>}
    {recordingOpen && <NewRecording close={() => setRecordingOpen(false)} destinationLabel={adapter?.label} save={saveAudio} />}
    </div>
    {destination && <aside className="card recording-library" aria-labelledby="account-recordings-heading">
      <div className="card-header"><h2 id="account-recordings-heading"><FolderOpen size={18} /> Recordings</h2></div>
      {!recordings.length && <p className="storage-note">No recordings saved here yet.</p>}
      <ul>{recordings.map(file => <li key={file.id}><button type="button" disabled={busy} aria-current={file.id === selectedId || undefined} onClick={() => void openRecording(file.id)}>
        <FileAudio size={16} /><span><strong>{labels.get(file.id)}</strong></span></button></li>)}</ul>
    </aside>}
  </div>
}

function HostedStudy({ namespace }: { namespace: string }) {
  const [destination, setDestination] = useState<Destination | ''>('')
  const [notebooks, setNotebooks] = useState<StorageNotebook[]>([])
  const [selected, setSelected] = useState('')
  const [items, setItems] = useState<StorageStudyItem[]>([])
  const [newName, setNewName] = useState('')
  const [addingNotebook, setAddingNotebook] = useState(false)
  const [task, setTask] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const activeNotebook = notebooks.find(notebook => notebook.id === selected)
  const adapter = destination ? getStorageAdapter(destination, namespace) : null

  async function refreshNotebooks(target: Destination) {
    const next = await getStorageAdapter(target, namespace).listNotebooks()
    setNotebooks(next)
    setSelected(current => next.some(notebook => notebook.id === current) ? current : '')
  }
  useEffect(() => {
    if (!destination) return
    setSelected(''); setMessage('')
    void refreshNotebooks(destination).catch(cause => setMessage(cause instanceof Error ? cause.message : 'Could not load notebooks.'))
  }, [destination, namespace])
  useEffect(() => {
    if (!selected || !destination) return
    void (async () => {
      try {
        setItems(await getStorageAdapter(destination, namespace).listStudy(selected))
      } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'Could not load this notebook.') }
    })()
  }, [destination, namespace, selected])

  async function createNotebook(event: FormEvent) {
    event.preventDefault()
    if (!destination || !newName.trim()) return
    setBusy(true); setMessage('')
    try {
      const notebook = await adapter?.createNotebook(newName)
      if (!notebook) return
      setNotebooks(previous => [...previous, notebook])
      setSelected(notebook.id); setNewName(''); setAddingNotebook(false)
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'Could not create the notebook.') }
    finally { setBusy(false) }
  }

  async function addItem(item: StorageStudyItem) {
    if (!adapter) return
    await adapter.saveStudy(item)
    setItems(await adapter.listStudy(item.style))
  }

  async function addTask(event: FormEvent) {
    event.preventDefault()
    if (!destination || !selected || !task.trim()) return
    setBusy(true); setMessage('')
    try {
      await addItem({ id: crypto.randomUUID(), style: selected, title: task.trim(), createdAt: Date.now(), kind: 'task', done: false })
      setTask('')
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'Could not save the task.') }
    finally { setBusy(false) }
  }

  async function addLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!destination || !selected) return
    const form = event.currentTarget
    const data = new FormData(form)
    const url = String(data.get('url') ?? '').trim()
    const title = String(data.get('title') ?? '').trim()
    try {
      const parsed = new URL(url)
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error()
      setBusy(true); setMessage('')
      await addItem({ id: crypto.randomUUID(), style: selected, title: title || parsed.hostname, createdAt: Date.now(), kind: 'link', url: parsed.href })
      form.reset()
    } catch (cause) { setMessage(cause instanceof Error && cause.message ? cause.message : 'Enter a valid http or https link.') }
    finally { setBusy(false) }
  }

  async function addFiles(files: FileList | null) {
    if (!files || !destination || !selected) return
    setBusy(true); setMessage('')
    try {
      for (const file of Array.from(files)) {
        const id = crypto.randomUUID()
        await adapter?.saveStudy({ id, style: selected, title: file.name, createdAt: Date.now(), kind: 'file', file, fileName: file.name, fileType: file.type })
      }
      if (adapter) setItems(await adapter.listStudy(selected))
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'Could not add these files.') }
    finally { setBusy(false) }
  }

  async function toggleTask(item: StorageStudyItem, done: boolean) {
    const updated = { ...item, done }
    setBusy(true)
    try {
      await adapter?.saveStudy(updated)
      if (adapter) setItems(await adapter.listStudy(selected))
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'Could not update the task.') }
    finally { setBusy(false) }
  }

  return <>
    <div className="project"><div><div className="recording-label"><BookOpen size={15} /> Study</div><h1>{activeNotebook?.name ?? 'Your notebooks'}</h1></div>
      <label className="storage-select"><span>Save location</span><select value={destination} onChange={event => setDestination(event.target.value as Destination | '')}>
        <option value="">Choose…</option><option value="device">This device</option><option value="cloud">Maestro cloud library</option>
      </select></label>
    </div>
    {destination && <>
      <div className="notebook-heading"><h2>Notebooks</h2><button className="button action" disabled={busy} onClick={() => setAddingNotebook(value => !value)}><Plus size={16} /> New notebook</button></div>
      {addingNotebook && <form className="notebook-create" onSubmit={event => void createNotebook(event)}>
        <label>Notebook name<input autoFocus maxLength={80} value={newName} onChange={event => setNewName(event.target.value)} placeholder="e.g. Soleá" /></label>
        <button className="button open-file" disabled={busy || !newName.trim()}>Create</button>
      </form>}
      <div className="style-list">{notebooks.map(notebook => <button key={notebook.id} className={'card style-card notebook-card' + (selected === notebook.id ? ' selected-notebook' : '')} onClick={() => setSelected(notebook.id)}>
        <BookOpen size={22} /><span>{notebook.name}</span>
      </button>)}</div>
      {activeNotebook && <div className="workspace study-workspace">
        <section className="card"><div className="card-header"><h2>Material</h2><label className="button plain">Add files
          <input type="file" multiple disabled={busy} onChange={event => { void addFiles(event.target.files); event.target.value = '' }} />
        </label></div><div className="study-body">
          <form className="study-link-form" onSubmit={event => void addLink(event)}>
            <label>Link<input name="url" type="url" required placeholder="https://…" /></label><label>Title<input name="title" placeholder="Optional" /></label><button className="button plain" disabled={busy}>Add link</button>
          </form>
          <ul className="study-items">{items.filter(item => item.kind !== 'task').map(item => <li key={item.id}>
            {item.kind === 'link' ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>
              : <button onClick={() => void adapter?.openStudyFile(item)}>{item.title}</button>}
          </li>)}</ul>
          {!items.some(item => item.kind !== 'task') && <p className="study-empty">Add music, sheet music, or links here.</p>}
        </div></section>
        <section className="card"><div className="card-header"><h2>Practice tasks</h2></div><div className="study-body">
          <form className="study-task-form" onSubmit={event => void addTask(event)}><input aria-label="New practice task" value={task} onChange={event => setTask(event.target.value)} placeholder="Add a practice task" />
            <button className="button action" disabled={busy || !task.trim()}>Add task</button></form>
          <ul className="study-items task-items">{items.filter(item => item.kind === 'task').map(item => <li key={item.id}><label className={item.done ? 'completed-task' : undefined}>
            <input type="checkbox" checked={Boolean(item.done)} disabled={busy} onChange={event => void toggleTask(item, event.target.checked)} /><span>{item.title}</span>
          </label></li>)}</ul>
        </div></section>
      </div>}
    </>}
    {!destination && <p className="storage-note">Choose where to keep your notebooks and study materials.</p>}
    {message && <p role="status" className="library-message">{message}</p>}
  </>
}

function formatBytes(bytes: number) {
  return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'
}

function UploadStatus({ name, sent, total, started }: { name: string; sent: number; total: number; started: number }) {
  const percent = total ? Math.min(100, Math.round(sent / total * 100)) : 0
  const seconds = (Date.now() - started) / 1000
  const rate = seconds > 2 && sent > 0 ? sent / seconds : 0
  const left = rate ? Math.ceil((total - sent) / rate) : null
  const remaining = left === null ? 'estimating time left…'
    : left >= 60 ? 'about ' + Math.ceil(left / 60) + ' min left' : 'about ' + left + ' s left'
  return <div className="upload-status" role="status" aria-live="polite">
    <div className="upload-status-line"><strong>Uploading {name}</strong><span>{percent}%</span></div>
    <progress max={100} value={percent} aria-label={'Upload progress for ' + name} />
    <p className="storage-note">{formatBytes(sent)} of {formatBytes(total)} · {percent >= 100 ? 'finishing…' : remaining}. Keep this page open until it finishes.</p>
  </div>
}
