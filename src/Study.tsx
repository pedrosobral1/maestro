import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeft, ArrowUpRight, BookOpen, ClipboardList, Download, FileText, Link2, Plus } from 'lucide-react'
import { download } from './download'
import { readEntries, saveEntries, styles, updateStudyTask } from './studyStorage'
import type { StudyEntry, Style } from './studyStorage'

export function Study({ style }: { style?: Style }) {
  if (style) return <StyleNotebook key={style.id} style={style} />
  return <>
    <div className="project"><h1>Study</h1></div>
    <div className="style-list" aria-label="Music styles">
      {styles.map(item => <a key={item.id} className="card style-card" href={'#study/' + item.id}>
        <BookOpen size={23} />
        <span>{item.name}</span>
        <ArrowUpRight size={17} />
      </a>)}
    </div>
  </>
}

function StyleNotebook({ style }: { style: Style }) {
  const [entries, setEntries] = useState<StudyEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [linkOpen, setLinkOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [linkTitle, setLinkTitle] = useState('')
  const [taskTitle, setTaskTitle] = useState('')
  const [taskEdit, setTaskEdit] = useState<{ id: string; title: string }>()

  useEffect(() => {
    let current = true
    readEntries(style.id).then(result => {
      if (current) setEntries(result)
    }).catch(() => {
      if (current) setError('Could not open this notebook in your browser.')
    }).finally(() => {
      if (current) setLoading(false)
    })
    return () => { current = false }
  }, [style.id])

  function entryBase(title: string) {
    return { id: crypto.randomUUID(), style: style.id, title, createdAt: Date.now() }
  }

  async function persist(write: () => Promise<void>) {
    setSaving(true)
    setError('')
    try {
      await write()
      setEntries(await readEntries(style.id))
      return true
    } catch {
      setError('Could not save to this notebook. Check your browser storage and try again.')
      return false
    } finally {
      setSaving(false)
    }
  }

  function save(items: StudyEntry[]) {
    return persist(() => saveEntries(items))
  }

  async function addLink(event: FormEvent) {
    event.preventDefault()
    let link: URL
    try {
      link = new URL(url.trim())
      if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password) throw new Error()
    } catch {
      setError('Enter an http or https webpage link.')
      return
    }
    if (await save([{ ...entryBase(linkTitle.trim() || link.hostname), kind: 'link', url: link.href }])) {
      setUrl('')
      setLinkTitle('')
      setLinkOpen(false)
    }
  }

  async function addTask(event: FormEvent) {
    event.preventDefault()
    const title = taskTitle.trim()
    if (title && await save([{ ...entryBase(title), kind: 'task', done: false }])) setTaskTitle('')
  }

  async function checkTask(task: Extract<StudyEntry, { kind: 'task' }>, done: boolean) {
    const updated = { ...task, done }
    setEntries(previous => previous.map(entry => entry.id === task.id ? updated : entry))
    if (!await persist(() => updateStudyTask(task.id, { done }))) {
      setEntries(previous => previous.map(entry => entry.id === task.id ? task : entry))
    }
  }

  async function renameTask(event: FormEvent, task: Extract<StudyEntry, { kind: 'task' }>, title: string) {
    event.preventDefault()
    const trimmed = title.trim()
    if (busy || !trimmed) return
    if (trimmed === task.title || await persist(() => updateStudyTask(task.id, { title: trimmed }))) setTaskEdit(undefined)
  }

  const material = entries.filter(entry => entry.kind !== 'task')
  const tasks = entries.filter(entry => entry.kind === 'task')
  const busy = loading || saving
  return <>
    <div className="project">
      <div>
        <a className="study-back" href="#study"><ArrowLeft size={15} /> All styles</a>
        <h1>{style.name}</h1>
      </div>
    </div>
    {loading && <p className="study-status" role="status">Opening notebook…</p>}
    {error && <p className="study-status error" role="alert">{error}</p>}
    <div className="workspace study-workspace">
      <section className="card" aria-labelledby="material-heading">
        <div className="card-header">
          <h2 id="material-heading"><BookOpen size={19} /> Material</h2>
          <div className="study-actions">
            <label className={'button plain' + (busy ? ' disabled' : '')}><Plus size={15} /> Add files
              <input type="file" multiple disabled={busy} onChange={event => {
                const files = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (files.length) void save(files.map(file => ({ ...entryBase(file.name), kind: 'file', file })))
              }} />
            </label>
            <button type="button" className="button plain" disabled={busy} aria-expanded={linkOpen} onClick={() => setLinkOpen(!linkOpen)}><Link2 size={15} /> Add link</button>
          </div>
        </div>
        <div className="study-body">
          {linkOpen && <form className="study-link-form" onSubmit={event => void addLink(event)} noValidate>
            <label>Webpage link <input type="url" required autoFocus value={url} placeholder="https://…" onChange={event => setUrl(event.target.value)} /></label>
            <label>Title (optional) <input value={linkTitle} maxLength={150} onChange={event => setLinkTitle(event.target.value)} /></label>
            <button type="submit" className="button open-file" disabled={busy || !url.trim()}>Save link</button>
          </form>}
          {!loading && !material.length && <p className="study-empty">Add recordings, sheet music, or links to study here.</p>}
          <ul className="study-items">
            {material.map(entry => <li key={entry.id}>
              {entry.kind === 'link'
                ? <a href={entry.url} target="_blank" rel="noopener noreferrer"><Link2 size={16} /><span>{entry.title}</span><ArrowUpRight size={15} /></a>
                : <button type="button" onClick={() => download(entry.file, entry.file.name)} aria-label={'Download ' + entry.title}><FileText size={16} /><span>{entry.title}</span><Download size={15} /></button>}
            </li>)}
          </ul>
        </div>
      </section>
      <section className="card" aria-labelledby="study-tasks-heading">
        <div className="card-header"><h2 id="study-tasks-heading"><ClipboardList size={19} /> Tasks</h2></div>
        <div className="study-body">
          <form className="study-task-form" onSubmit={event => void addTask(event)}>
            <input aria-label="New study task" placeholder="Add a practice task" value={taskTitle} maxLength={180} onChange={event => setTaskTitle(event.target.value)} />
            <button type="submit" className="button action" disabled={busy || !taskTitle.trim()}><Plus size={15} /> Add task</button>
          </form>
          <ul className="study-items task-items">
            {tasks.map(entry => <li key={entry.id}>
              {taskEdit?.id === entry.id ? <form className="study-task-edit" onSubmit={event => void renameTask(event, entry, taskEdit.title)}>
                <input aria-label="Task title" autoFocus value={taskEdit.title} maxLength={Math.max(180, entry.title.length)} disabled={busy}
                  onChange={event => setTaskEdit({ id: entry.id, title: event.target.value })} />
                <button type="submit" className="button action" disabled={busy || !taskEdit.title.trim()}>Save</button>
                <button type="button" className="button plain" disabled={busy} onClick={() => setTaskEdit(undefined)}>Cancel</button>
              </form> : <div className="study-task-row">
                <label className={entry.done ? 'completed-task' : undefined}>
                  <input type="checkbox" checked={entry.done} disabled={busy} onChange={event => void checkTask(entry, event.target.checked)} />
                  <span>{entry.title}</span>
                </label>
                <button type="button" className="button plain" aria-label={'Edit ' + entry.title} disabled={busy || Boolean(taskEdit)}
                  onClick={() => setTaskEdit({ id: entry.id, title: entry.title })}>Edit</button>
              </div>}
            </li>)}
          </ul>
        </div>
      </section>
    </div>
  </>
}
