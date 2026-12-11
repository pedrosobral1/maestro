import { useState } from 'react'
import type { FormEvent } from 'react'
import { timecode } from './music'
import type { ChordEvent } from './music'
import { useDraft } from './useDraft'

export const fretOptions = Array.from({ length: 24 }, (_, index) => index + 1)

export function CapoSelect({ id, value, disabled, onChange }: {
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

export function DraftStatus({ draft }: { draft: ReturnType<typeof useDraft> }) {
  return <div className="draft-status">
    {draft.path && <span>{draft.path}</span>}
    <span role={draft.error ? 'alert' : 'status'} className={draft.error ? 'error' : undefined}>
      {draft.error || (draft.status === 'Resolve both edits' ? 'Both editors changed these lines. Keep the text you want and remove the conflict markers to save.' : draft.status)}
    </span>
  </div>
}

export function ChordEditor({ event, current, save }: { event: ChordEvent; current: string; save: (label: string) => void }) {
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
