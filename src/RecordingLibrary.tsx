import { useEffect, useRef, useState } from 'react'
import { FileAudio, FolderOpen, RefreshCw } from 'lucide-react'

type Recording = { path: string; name: string; id: string; harmony: boolean }

export function RecordingLibrary({ selectedId, open }: { selectedId?: string; open: (file: File, harmony: boolean) => void }) {
  const [recordings, setRecordings] = useState<Recording[] | null>(null)
  const [revision, setRevision] = useState(0)
  const [opening, setOpening] = useState('')
  const [listError, setListError] = useState('')
  const [openError, setOpenError] = useState('')
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    async function refresh() {
      try {
        const response = await fetch('/api/recordings', {
          headers: { 'X-Maestro-Local': '1' }, cache: 'no-store', signal: controller.signal,
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error)
        if (!controller.signal.aborted) {
          setRecordings(result)
          setListError('')
        }
      } catch {
        if (!controller.signal.aborted) setListError('Could not load the Recordings folder.')
      }
    }
    void refresh()
    const poll = window.setInterval(() => void refresh(), 4000)
    return () => {
      controller.abort()
      window.clearInterval(poll)
    }
  }, [revision, selectedId])

  useEffect(() => () => pending.current?.abort(), [])

  async function openRecording(recording: Recording) {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setOpening(recording.path)
    setOpenError('')
    try {
      const response = await fetch('/api/recordings/audio?' + new URLSearchParams({ path: recording.path }), {
        headers: { 'X-Maestro-Local': '1' }, signal: controller.signal,
      })
      if (!response.ok) throw new Error('Could not open this recording.')
      const blob = await response.blob()
      controller.signal.throwIfAborted()
      const lastModified = Number(response.headers.get('X-Maestro-File-Mtime'))
      const file = new File([blob], recording.name, { type: blob.type, lastModified })
      const id = JSON.stringify([file.name, file.size, file.lastModified])
      open(file, id === recording.id && recording.harmony)
    } catch (error) {
      if (!controller.signal.aborted) setOpenError(error instanceof Error ? error.message : 'Could not open this recording.')
    } finally {
      if (!controller.signal.aborted) {
        setOpening('')
        pending.current = null
      }
    }
  }

  return <aside className="card recording-library" aria-labelledby="recordings-heading">
    <div className="card-header">
      <h2 id="recordings-heading"><FolderOpen size={19} /> Recordings</h2>
      <button className="icon-button" type="button" aria-label="Refresh recordings" title="Refresh recordings"
        onClick={() => setRevision(previous => previous + 1)}><RefreshCw size={16} /></button>
    </div>
    {listError && <p role="alert" className="error">{listError}</p>}
    {openError && <p role="alert" className="error">{openError}</p>}
    {opening && <p role="status">Opening recording…</p>}
    {recordings === null && !listError && <p role="status">Loading recordings…</p>}
    {recordings?.length === 0 && <p>New takes saved to the Recordings folder will appear here.</p>}
    {recordings && <ul>
      {recordings.map(recording => {
        const slash = recording.path.lastIndexOf('/')
        const folder = slash >= 0 ? recording.path.slice(0, slash) : ''
        return <li key={recording.path}>
          <button type="button" aria-current={recording.id === selectedId ? 'true' : undefined}
            aria-label={'Open ' + recording.path} disabled={opening === recording.path} onClick={() => void openRecording(recording)}>
            <FileAudio size={16} />
            <span>
              <strong>{recording.name}</strong>
              {(folder || recording.harmony) && <small>{[folder, recording.harmony ? 'Harmony saved' : ''].filter(Boolean).join(' · ')}</small>}
            </span>
          </button>
        </li>
      })}
    </ul>}
  </aside>
}
