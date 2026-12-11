import { useCallback, useEffect, useState } from 'react'
import { merge } from 'node-diff3'

type Lane = 'Recording' | 'Analysis'
type Session = {
  draft: string
  saved?: string
  update: (next: string) => void
  sync: () => void
}

export function useDraft(lane: Lane, id: string, title: string, initial: string, enabled: boolean) {
  const [session] = useState<Session>(() => ({ draft: initial, update: () => {}, sync: () => {} }))
  const [text, setText] = useState(initial)
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState<'Opening…' | 'Saving…' | 'Saved to Mac' | 'Resolve both edits'>('Opening…')

  useEffect(() => {
    if (!enabled) return
    const metadata = { lane, id, title, initial: session.draft }
    let busy = false
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const hasConflict = (value: string) => /^(?:<<<<<<< Maestro draft|>>>>>>> File on disk)$/m.test(value)
    const request = (body: { base: string; text: string } | undefined, keepalive = false) => fetch('/api/drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Maestro-Local': '1' },
      body: JSON.stringify({ ...metadata, ...body }),
      keepalive,
    })
    async function sync() {
      if (busy || disposed || hasConflict(session.draft)) return
      busy = true
      const sent = session.draft
      const changes = session.saved !== undefined && sent !== session.saved ? { base: session.saved, text: sent } : undefined
      try {
        const response = await request(changes)
        const result = await response.json()
        if (!response.ok) throw new Error(result.error)
        if (disposed) return
        setPath(result.path)
        setError('')
        session.saved = result.text
        const returned = result.conflict ?? result.text
        if (session.draft === sent) {
          session.draft = returned
        } else if (returned !== sent) {
          session.draft = merge(session.draft.split('\n'), sent.split('\n'), returned.split('\n'), {
            label: { a: 'Maestro draft', b: 'File on disk' },
          }).result.join('\n')
        }
        setText(session.draft)
        setStatus(hasConflict(session.draft) ? 'Resolve both edits' : session.draft === session.saved ? 'Saved to Mac' : 'Saving…')
      } catch (cause) {
        if (!disposed) setError(cause instanceof Error ? cause.message : 'Could not sync this file.')
      } finally {
        busy = false
      }
    }
    session.update = next => {
      session.draft = next
      setText(next)
      setStatus(hasConflict(next) ? 'Resolve both edits' : 'Saving…')
      clearTimeout(timer)
      timer = setTimeout(() => void sync(), 300)
    }
    session.sync = () => {
      if (busy) return
      clearTimeout(timer)
      void sync()
    }
    void sync()
    const poll = setInterval(() => void sync(), 1000)
    return () => {
      disposed = true
      clearInterval(poll)
      clearTimeout(timer)
      session.update = () => {}
      session.sync = () => {}
      if (session.saved !== undefined && session.saved !== session.draft && !hasConflict(session.draft)) {
        const pending = { base: session.saved, text: session.draft }
        const bytes = new TextEncoder().encode(JSON.stringify({ ...metadata, ...pending })).length
        void request(pending, bytes < 60_000).catch(() => {})
      }
    }
  }, [enabled, id, lane, session, title])

  const update = useCallback((next: string | ((current: string) => string)) => {
    session.update(typeof next === 'string' ? next : next(session.draft))
  }, [session])
  const save = useCallback(() => session.sync(), [session])
  return { text, path, status, error, update, save }
}
