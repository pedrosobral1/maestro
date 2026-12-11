import { useEffect, useRef, useState } from 'react'
import { Mic, Square } from 'lucide-react'
import { captureMicrophone } from './microphone'
import { timecode } from './music'

function recordingError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Allow microphone access in your browser and try again.'
    if (error.name === 'NotFoundError') return 'Connect a microphone and try again.'
    if (error.name === 'NotReadableError') return 'Could not open the microphone. Check your sound settings and try again.'
  }
  return error instanceof Error ? error.message : 'Could not record from the microphone.'
}

export function NewRecording({ close, save, destinationLabel }: { close: () => void; save: (file: File) => Promise<void>; destinationLabel?: string }) {
  const [name, setName] = useState('')
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'stopping' | 'ready'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [wave, setWave] = useState<Blob>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const attempt = useRef<AbortController | null>(null)
  const stopCapture = useRef<(() => void) | null>(null)

  useEffect(() => {
    dialog.current?.showModal()
    return () => attempt.current?.abort()
  }, [])

  useEffect(() => {
    if (phase !== 'recording') return
    const start = performance.now()
    const timer = window.setInterval(() => setSeconds((performance.now() - start) / 1000), 250)
    return () => window.clearInterval(timer)
  }, [phase])

  async function record() {
    if (attempt.current) return
    const controller = new AbortController()
    attempt.current = controller
    setError('')
    setSeconds(0)
    setPhase('starting')
    try {
      const capture = await captureMicrophone(controller.signal)
      stopCapture.current = capture.stop
      setPhase('recording')
      const take = await capture.take
      if (!take.seconds) throw new Error('No audio was captured. Try recording a little longer.')
      setWave(take.wave)
      setSeconds(take.seconds)
      setPhase('ready')
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(recordingError(cause))
        setPhase('idle')
      }
    } finally {
      attempt.current = null
      stopCapture.current = null
    }
  }

  async function saveFile() {
    if (!wave || saving) return
    setSaving(true)
    setError('')
    try {
      const cleanName = name.trim().replace(/\.wav$/i, '') || 'Recording'
      await save(new File([wave], cleanName + '.wav', { type: wave.type || 'audio/wav', lastModified: Date.now() }))
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Could not save the recording. Try again.')
    } finally {
      setSaving(false)
    }
  }

  const capturing = phase === 'recording' || phase === 'stopping'
  return <dialog ref={dialog} className="card recording-dialog" aria-labelledby="new-recording-heading" onCancel={event => {
    event.preventDefault()
    if (!capturing && phase !== 'ready') close()
  }}>
    <div className="card-header">
      <h2 id="new-recording-heading"><Mic size={19} /> New file</h2>
    </div>
    <div className="recording-dialog-body">
      <label htmlFor="recording-name">File name</label>
      <input id="recording-name" autoFocus disabled={saving} maxLength={100} value={name} placeholder="Recording" onChange={event => setName(event.target.value)} />
      {phase === 'starting' && <p role="status">Waiting for microphone access…</p>}
      {capturing && <p role="status" className="recording-status">{phase === 'recording' ? 'Recording' : 'Finishing'} <span>{timecode(seconds)}</span></p>}
      {phase === 'ready' && <p role="status">{saving ? 'Saving WAV…' : timecode(seconds) + ' recorded.' + (destinationLabel ? ' Saves to ' + destinationLabel + '.' : '')}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="recording-actions">
        {!capturing && <button className="button plain" type="button" disabled={saving} onClick={close}>{phase === 'ready' ? 'Discard recording' : 'Cancel'}</button>}
        {phase === 'idle' && <button className="button open-file" type="button" onClick={() => void record()}><Mic size={16} /> Record directly</button>}
        {capturing && <button className="button stop-recording" type="button" disabled={phase === 'stopping'} onClick={() => {
          setPhase('stopping')
          stopCapture.current?.()
        }}><Square size={15} /> Stop recording</button>}
        {phase === 'ready' && <button className="button open-file" type="button" disabled={saving} onClick={() => void saveFile()}>Save and open</button>}
      </div>
    </div>
  </dialog>
}
