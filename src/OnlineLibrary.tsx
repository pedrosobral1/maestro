import { useEffect, useState } from 'react'
import { AudioLines, BookOpen, Download, FileAudio, FolderOpen, Play, Upload } from 'lucide-react'
import { readEntries, styles } from './studyStorage'
import { audioFingerprint } from './arrangementFile'
import type { Lane } from './arrangementFile'
import type { StudyEntry } from './studyStorage'

type CloudFile = { id: string; kind: 'recording' | 'attachment'; name: string; bytes?: number | string }
type LocalFile = { id: string; path: string; name: string }
type Chart = { lane: Lane; revision: number; chart: string; settings: Record<string, unknown> }
type CloudStudy = Omit<StudyEntry, 'file'> & { fileId?: string; url?: string; done?: boolean }
const lanes: Lane[] = ['Recording', 'Analysis']
const localHeaders = { 'X-Maestro-Local': '1' }
const audioTypes: Record<string, string> = {
  aac: 'audio/aac', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf', flac: 'audio/flac',
  m4a: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm',
}

function baseName(name: string) {
  return name.replace(/\.[a-z\d]+$/i, '').replace(/_/g, ' ')
}

function extension(name: string) {
  return /\.([a-z\d]+)$/i.exec(name)?.[1].toUpperCase() ?? ''
}

function formatBytes(bytes: number) {
  return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'
}

async function body<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new Error(result?.error || 'The library request could not finish.')
  return result
}

function localSettings(lane: Lane, id: string) {
  const prefix = lane === 'Recording' ? 'maestro:recording:' : 'maestro:arrangement:'
  const value = localStorage.getItem(prefix + id)
  if (!value) return null
  return JSON.parse(value) as Record<string, unknown>
}

export function OnlineLibrary({ local, accounts, showAccountActions = true }: { local: boolean; accounts: boolean; showAccountActions?: boolean }) {
  const [token, setToken] = useState('')
  const [files, setFiles] = useState<CloudFile[]>()
  const [project, setProject] = useState<{ file: CloudFile; url: string }>()
  const [study, setStudy] = useState<CloudStudy[]>([])
  const [candidates, setCandidates] = useState<LocalFile[]>()
  const [selected, setSelected] = useState<string[]>([])
  const [studyItems, setStudyItems] = useState<StudyEntry[]>([])
  const [includeStudy, setIncludeStudy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checkingSession, setCheckingSession] = useState(accounts)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!accounts) return
    const controller = new AbortController()
    const load = (path: string) => fetch('/api/library' + path, { signal: controller.signal, cache: 'no-store' })
    void (async () => {
      try {
        const filesResponse = await load('/files')
        if (filesResponse.status === 401) return
        const libraryFiles = await body<CloudFile[]>(filesResponse)
        const items = await body<CloudStudy[]>(await load('/study'))
        if (!controller.signal.aborted) {
          setStudy(items)
          setFiles(libraryFiles)
        }
      } catch {
        if (!controller.signal.aborted) setMessage('Could not open your library. Try reloading.')
      } finally {
        if (!controller.signal.aborted) setCheckingSession(false)
      }
    })()
    return () => controller.abort()
  }, [accounts])

  async function request<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
    const headers: Record<string, string> = {}
    if (!accounts) headers.Authorization = 'Bearer ' + token.trim()
    if (data !== undefined) headers['Content-Type'] = 'application/json'
    const response = await fetch('/api/library' + path, { method, headers, body: JSON.stringify(data), cache: 'no-store' })
    if (accounts && response.status === 401) {
      setFiles(undefined)
      setProject(undefined)
      setStudy([])
    }
    if (response.status === 204) return undefined as T
    return body<T>(response)
  }

  async function perform(action: () => Promise<void>) {
    setBusy(true)
    setMessage('')
    try {
      await action()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The library request could not finish.')
    } finally {
      setBusy(false)
    }
  }

  async function refresh() {
    const [libraryFiles, items] = await Promise.all([request<CloudFile[]>('/files'), request<CloudStudy[]>('/study')])
    setFiles(libraryFiles)
    setStudy(items)
  }

  async function upload(file: File, kind: CloudFile['kind'], sourceKey?: string) {
    if (!file.size || file.size > 100 * 1024 * 1024) throw new Error(file.name + ' must be under 100 MB.')
    const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
    const contentType = kind === 'recording'
      ? (file.type.startsWith('audio/') ? file.type : audioTypes[extension]) : file.type || 'application/octet-stream'
    if (!contentType) throw new Error('Choose a supported audio file.')
    const hex = await audioFingerprint(file)
    const sha256 = btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map(byte => parseInt(byte, 16))))
    const result = await request<{ id: string; upload?: string; uploadHeaders?: Record<string, string> }>('/files', 'POST',
      { name: file.name, kind, contentType, bytes: file.size, sha256, sourceKey })
    if (result.upload) {
      const response = await fetch(result.upload, { method: 'PUT', headers: result.uploadHeaders, body: file })
      if (!response.ok) throw new Error('Could not upload ' + file.name + '.')
      await request('/files/' + result.id + '/complete', 'POST')
    }
    return result.id
  }

  async function open(file: CloudFile) {
    const playback = await request<{ url: string }>('/files/' + file.id + '/playback')
    setProject({ file, url: playback.url })
  }

  async function preview() {
    const [recordings, materials] = await Promise.all([
      fetch('/api/recordings', { headers: localHeaders }).then(body<LocalFile[]>),
      Promise.all(styles.map(style => readEntries(style.id))),
    ])
    setCandidates(recordings)
    setSelected([])
    setIncludeStudy(false)
    setStudyItems(materials.flat())
  }

  async function migrate() {
    let imported = 0
    const failures: string[] = []
    for (const candidate of candidates?.filter(file => selected.includes(file.path)) ?? []) {
      try {
        const query = new URLSearchParams({ path: candidate.path, id: candidate.id })
        const [response, metadata] = await Promise.all([
          fetch('/api/recordings/audio?' + query, { headers: localHeaders }),
          fetch('/api/recordings/charts?' + query, { headers: localHeaders })
            .then(body<{ charts: Partial<Record<Lane, string>>; demo: boolean }>),
        ])
        if (!response.ok) throw new Error('Could not read the selected recording.')
        const audio = await response.blob()
        const actualId = JSON.stringify([candidate.name, audio.size, Number(response.headers.get('X-Maestro-File-Mtime'))])
        if (actualId !== candidate.id) throw new Error('The recording changed. Refresh the preview.')
        const sourceKey = await audioFingerprint(new Blob([JSON.stringify([candidate.path, candidate.id])]))
        const id = await upload(new File([audio], candidate.name, { type: audio.type }), 'recording', sourceKey)
        const existing = await request<Chart[]>('/files/' + id + '/charts')
        for (const chartLane of lanes) {
          const settings = localSettings(chartLane, candidate.id) ??
            (metadata.demo && chartLane === 'Analysis' ? localSettings(chartLane, 'tangos-first') : null)
          if (existing.some(chart => chart.lane === chartLane) || (metadata.charts[chartLane] === undefined && !settings)) continue
          const { chart, ...rest } = settings ?? {}
          await request('/files/' + id + '/charts/' + chartLane, 'PUT', {
            revision: 0, chart: metadata.charts[chartLane] ?? (typeof chart === 'string' ? chart : ''), settings: rest,
          })
        }
        imported++
      } catch (error) {
        failures.push(candidate.path + ' — ' + (error instanceof Error ? error.message : 'Import failed.'))
      }
    }
    if (includeStudy) {
      const alreadySaved = new Set(study.map(item => item.id))
      for (const entry of studyItems.filter(item => !alreadySaved.has(item.id))) {
        try {
          if (entry.kind === 'file') {
            const { file, ...metadata } = entry
            const fileId = await upload(file, 'attachment')
            await request('/study/' + entry.id, 'PUT', { ...metadata, fileId })
          } else await request('/study/' + entry.id, 'PUT', entry)
          imported++
        } catch (error) {
          failures.push(entry.title + ' — ' + (error instanceof Error ? error.message : 'Import failed.'))
        }
      }
    }
    await refresh()
    setMessage([imported + ' selected items copied or already present.', ...failures].join('\n'))
  }

  if (!files && accounts) {
    const outcome = new URLSearchParams(window.location.search).get('signin')
    const notice = message || (outcome === 'invite' ? 'Use a verified email on the invitation list.'
      : outcome === 'failed' ? 'Sign-in could not finish. Please try again.' : '')
    return <section className="library-entry" aria-labelledby="library-login-title">
      <div className="library-entry-intro">
        <p className="library-entry-title">Your private library</p>
        <p>Open your recordings, chord charts, and study materials from any device.</p>
      </div>
      <div className="library-entry-access" aria-busy={checkingSession}>
        <h1 id="library-login-title">Log in to Maestro-DB</h1>
        <p>Use the email address that received your invitation.</p>
        {checkingSession ? <p role="status">Checking your session…</p>
          : <a className="button library-entry-link" href="/api/account/login">Log in <span aria-hidden="true">→</span></a>}
        {notice && <p className="library-entry-notice" role="status">{notice}</p>}
      </div>
    </section>
  }

  if (!files) return <section className="card online-library">
    <h1>Private library</h1>
    <form onSubmit={event => {
      event.preventDefault()
      void perform(refresh)
    }}>
      <label>Library access token <input type="password" autoComplete="off" required value={token}
        onChange={event => setToken(event.target.value)} /></label>
      <button className="button action" disabled={busy}>Connect</button>
    </form>
    {message && <p role="status">{message}</p>}
  </section>

  const recordings = files.filter(file => file.kind === 'recording')
  const totalBytes = recordings.reduce((sum, file) => sum + (Number(file.bytes) || 0), 0)
  const uploadButton = <label className={'button open-file' + (busy ? ' disabled' : '')}><Upload size={16} /> Upload audio
    <input type="file" accept="audio/*,.wav,.m4a,.flac,.aiff" disabled={busy} onChange={event => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (file) void perform(async () => { await upload(file, 'recording'); await refresh() })
    }} />
  </label>

  return <section className="online-library library-view">
    <div className="project">
      <div>
        <div className="recording-label"><FolderOpen size={15} /> Private library</div>
        <h1>Your recordings</h1>
        <p className="library-summary">{recordings.length
          ? recordings.length + (recordings.length === 1 ? ' recording' : ' recordings') + (totalBytes ? ' · ' + formatBytes(totalBytes) : '')
          : 'Nothing uploaded yet'}</p>
      </div>
      <div className="project-actions">
        {uploadButton}
        {showAccountActions && <button className="button plain" disabled={busy} onClick={() => {
          if (accounts) {
            void perform(async () => {
              const response = await fetch('/api/account/logout', { method: 'POST' })
              if (!response.ok) await body(response)
              window.location.reload()
            })
            return
          }
          setFiles(undefined); setToken(''); setProject(undefined); setStudy([])
          setCandidates(undefined); setSelected([]); setStudyItems([]); setIncludeStudy(false); setMessage('')
        }}>{accounts ? 'Sign out' : 'Disconnect'}</button>}
      </div>
    </div>
    {busy && <p role="status" className="library-busy">Working…</p>}
    {message && <p role="status" className="library-message">{message}</p>}
    <div className="library-grid">
      <section className="card library-list" aria-label="Recordings">
        <div className="card-header"><h2><FileAudio size={18} /> Recordings</h2></div>
        {recordings.length ? <ul>{recordings.map(file => <li key={file.id} className={project?.file.id === file.id ? 'library-open' : undefined}>
          <button type="button" disabled={busy} aria-current={project?.file.id === file.id || undefined}
            aria-expanded={project?.file.id === file.id}
            onClick={() => project?.file.id === file.id ? setProject(undefined) : void perform(() => open(file))}>
            <span className="library-file-icon">{project?.file.id === file.id ? <AudioLines size={16} /> : <Play size={16} />}</span>
            <span className="library-file-text"><strong>{baseName(file.name)}</strong>
              <small>{[extension(file.name), file.bytes ? formatBytes(Number(file.bytes)) : ''].filter(Boolean).join(' · ')}</small></span>
          </button>
          {project?.file.id === file.id && <div className="library-player">
            <audio key={project.url} controls autoPlay src={project.url} />
            <a className="button plain" href={project.url} download={project.file.name}><Download size={15} /> Download</a>
          </div>}
        </li>)}</ul> : <div className="library-empty">
          <p>Your library has no recordings yet.</p>
          {uploadButton}
        </div>}
      </section>
    </div>
    {study.length > 0 && <section className="card library-study">
      <div className="card-header"><h2><BookOpen size={18} /> Study</h2></div>
      <ul className="study-items">{study.map(item => <li key={item.id}>
        {item.kind === 'link' ? <a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> :
          item.kind === 'file' ? <button className="button plain" disabled={busy} onClick={() => void perform(async () => {
            const { url } = await request<{ url: string }>('/files/' + item.fileId + '/playback')
            window.location.assign(url)
          })}>{item.title}</button> : <span>{item.done ? '✓ ' : ''}{item.title}</span>}
      </li>)}</ul>
    </section>}
    {local && <section className="card library-import">
      <div className="card-header"><h2>Import existing projects</h2></div>
      <button className="button plain" disabled={busy} onClick={() => void perform(preview)}>Review local projects</button>
      {candidates && <>
        <p>Choose recordings to copy with their saved charts and settings.</p>
        <ul className="online-files">{candidates.map(file => <li key={file.path}>
          <label><input type="checkbox" disabled={busy} checked={selected.includes(file.path)} onChange={event => {
            const checked = event.target.checked
            setSelected(previous => checked ? [...previous, file.path] : previous.filter(path => path !== file.path))
          }} />{file.path}</label>
        </li>)}</ul>
        <label><input type="checkbox" disabled={busy || studyItems.length === 0} checked={includeStudy}
          onChange={event => setIncludeStudy(event.target.checked)} /> Include this browser’s Study notebook ({studyItems.length})</label>
        <button className="button action" disabled={busy || (!selected.length && !includeStudy)}
          onClick={() => void perform(migrate)}>Copy selected to library</button>
      </>}
    </section>}
  </section>
}
