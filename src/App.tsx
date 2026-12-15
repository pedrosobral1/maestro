import { useEffect, useState, useSyncExternalStore } from 'react'
import { AudioLines, BookOpen, FileAudio, FilePlus2, FolderOpen, Guitar, Mic, ScanLine } from 'lucide-react'
import { NewRecording } from './NewRecording'
import { Study } from './Study'
import { styles } from './studyStorage'
import { OnlineLibrary } from './OnlineLibrary'
import { RecordingLibrary } from './RecordingLibrary'
import { AccountWorkspace } from './HostedApp'
import { accept, trackFromFile } from './track'
import type { Track } from './track'
import { Studio } from './Studio'

const hostedLibraryUrl = import.meta.env.VITE_MAESTRO_LIBRARY_URL as string | undefined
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

export function App() {
  const [workspace, setWorkspace] = useState<{ local: boolean; library: boolean; accounts?: boolean }>()
  const [accountSession, setAccountSession] = useState<{ authenticated: boolean; deviceNamespace?: string }>()
  const [accountError, setAccountError] = useState('')
  const [recordingTake, setRecordingTake] = useState<Track>()
  const [analysisTake, setAnalysisTake] = useState<Track>()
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
              <h1 className={isRecording && recording ? 'recording-title' : undefined}>{recording ? recording.name.replace(/\.[a-z\d]+$/i, '') : 'Recording'}</h1>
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
            {analysisTake
              ? <Studio key={analysisTake.id} recording={analysisTake} lane="Analysis" paused={librarySelected || section !== 'analysis'}
                showAnalysis={!librarySelected && section === 'analysis'} />
              : <p className="card empty-take">Open a WAV, M4A or MP3 to find its chords.</p>}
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
