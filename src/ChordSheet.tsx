import { memo, useState } from 'react'
import type { CSSProperties } from 'react'
import { Plus } from 'lucide-react'
import { addChordRow, beatsInMeter, chordBeats, chordSection, editBarline, editChordBar, editChordBeat, meterLabel, meterOptions, moveChordRow, readChordSheet } from './tablature'
import type { EndBar, Meter, StartBar } from './tablature'

type Measure = { line: number; bar: number }
// Longer chord names (Abm7b5, E7/G#) get a smaller font so they fit the beat cell. In the read-only
// sheet the suffix after the root and minor m is set smaller, as on printed charts: it counts 0.7 per letter.
const chordParts = (label = '') => /^([A-G][#b]?(?:m(?!aj))?)(.*)$/.exec(label)?.slice(1) ?? [label, '']
const chars = (label = '', smallSuffix = false) => {
  const [root, suffix] = smallSuffix ? chordParts(label) : [label, '']
  return { '--chars': Math.max(3, root.length + Math.ceil(suffix.length * 0.7)) } as CSSProperties
}
const ChordName = ({ label = '' }) => {
  const [root, suffix] = chordParts(label)
  return <>{root}{suffix && <small className="chord-suffix">{suffix}</small>}</>
}

const starts: { mark: StartBar; label: string }[] = [
  { mark: '|', label: 'Single |' },
  { mark: '||', label: 'Double ||' },
  { mark: '|:', label: 'Start repeat |:' },
]
const ends: { mark: EndBar; label: string }[] = [
  { mark: '|', label: 'Single |' },
  { mark: '||', label: 'Double ||' },
  { mark: ':||', label: 'End repeat :||' },
]

export const ChordSheet = memo(function ChordSheet({ text, update, activeBeat }: {
  text: string; update?: (next: string) => void; activeBeat: number | null
}) {
  const sections = readChordSheet(text)
  const columns = Math.max(4, ...sections.flatMap(section => section.rows.map(row => row.bars.length)))
  const minRowWidth = Math.max(4, ...sections.map(section => beatsInMeter(section.meter))) * columns * 29 + 20
  const [selected, setSelected] = useState<Measure>()
  const [showBeats, setShowBeats] = useState(true)
  const [destination, setDestination] = useState('')
  const selection = sections.flatMap(section => section.rows).find(row => row.line === selected?.line)
  const canRepeat = selected !== undefined && selection && selected.bar < selection.bars.length
  const source = sections.find(section => section.rows.some(row => row === selection))
  const destinations = source ? sections.filter(section => section !== source) : []
  const canMove = selection && destinations.some(section => String(section.line) === destination)
  let beatOffset = 0

  function changeMeter(line: number, name: string, meter: Meter) {
    const lines = text.split('\n')
    lines[line] = '### ' + name + ' · ' + meterLabel(meter)
    update?.(lines.join('\n'))
  }

  return <div className="chord-sheet">
    <div className="sheet-tools">
      <label className="sheet-beat-toggle"><input type="checkbox" checked={showBeats} onChange={event => setShowBeats(event.target.checked)} /> Show beat marks</label>
      {update && <>
      <button className="button plain" type="button" disabled={!canRepeat} onClick={() => {
        if (canRepeat) update(editChordBar(text, selected.line, selected.bar, '%'))
      }}><b aria-hidden="true">%</b> Repeat compás</button>
      {sections.length > 1 && <>
        <select aria-label="Move row to section" disabled={!source} value={canMove ? destination : ''} onChange={event => setDestination(event.target.value)}>
          <option value="">{source && selection ? source.name + ' row ' + (source.rows.indexOf(selection) + 1) + ' →' : 'Select a row'}</option>
          {destinations.map(section => <option key={section.line} value={section.line}>{section.name}</option>)}
        </select>
        <button className="button plain" type="button" disabled={!canMove} onClick={() => {
          if (!selection || !canMove) return
          update(moveChordRow(text, selection.line, Number(destination)))
          setSelected(undefined)
          setDestination('')
        }}>Move row</button>
      </>}
      <button className="button plain" type="button" onClick={() => {
        const last = sections.at(-1)
        const block = chordSection(last?.meter ?? '4/4', last ? 'Section ' + (sections.length + 1) : 'Intro')
        update((text.trimEnd() ? text.trimEnd() + '\n\n' : '') + block + '\n')
      }}><Plus size={15} /> Add section</button>
      </>}
    </div>
    {sections.map((section, index) => {
      const first = section.rows[0]
      const last = section.rows[section.rows.length - 1]
      const beats = beatsInMeter(section.meter)
      const hasOverflow = section.rows.some(row => row.bars.some(bar => chordBeats(bar).slice(beats).some(Boolean)))
      return <section className="sheet-section" key={section.line} aria-label={section.name + ' section'}>
        <div className="sheet-section-heading">
          <h3>{section.name}{!update && ' · ' + meterLabel(section.meter)}</h3>
          {update && <div className="sheet-tools">
            <label>Compás <select value={section.meter} aria-label={section.name + ' compás'} onChange={event => changeMeter(section.line, section.name, event.target.value as Meter)}>
              {meterOptions.map(meter => <option key={meter} value={meter}>{meterLabel(meter)}</option>)}
            </select></label>
            <label>Start <select value={first.start} aria-label={section.name + ' opening barline'} onChange={event => update(editBarline(text, first.line, { start: event.target.value as StartBar }))}>
              {starts.map(option => <option key={option.mark} value={option.mark}>{option.label}</option>)}
            </select></label>
            <label>End <select value={last.end} aria-label={section.name + ' closing barline'} onChange={event => update(editBarline(text, last.line, { end: event.target.value as EndBar }))}>
              {ends.map(option => <option key={option.mark} value={option.mark}>{option.label}</option>)}
            </select></label>
          </div>}
        </div>
        {hasOverflow && <p>Chords beyond this compás are kept in the Markdown notes and reappear if you switch back.</p>}
        <div className="sheet-scroll">
        {section.rows.map((row, rowIndex) => <div className="sheet-row" key={row.line} style={{ minWidth: minRowWidth }}>
          <div className={'sheet-edge opening' + (row.start !== '|' ? ' double' : '')} aria-hidden="true">{row.start === '|:' && <span>:</span>}</div>
          <div className="sheet-measures" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {row.bars.map((bar, barIndex) => {
              const entries = chordBeats(bar)
              const measureName = section.name + ' row ' + (rowIndex + 1) + ' bar ' + (barIndex + 1)
              const isPlaying = activeBeat !== null && activeBeat >= beatOffset && activeBeat < beatOffset + beats
              beatOffset += beats
              const isSelected = selected?.line === row.line && selected.bar === barIndex
              return <div key={barIndex} className={'sheet-measure' + (isSelected ? ' selected-measure' : '') + (isPlaying ? ' playing-measure' : '')}
                aria-current={isPlaying ? 'true' : undefined}
                style={{ gridTemplateColumns: `repeat(${beats}, minmax(0, 1fr))` }}>
                {bar === '%' && <span className="sheet-repeat" aria-label="Repeat compás">%</span>}
                {Array.from({ length: beats }, (_, beat) => <div className="sheet-beat" key={beat}>
                  {update ? <input type="text" spellCheck={false} autoComplete="off" style={chars(entries[beat])}
                    aria-label={measureName + ' beat ' + (beat + 1)} value={entries[beat] ?? ''}
                    onFocus={() => setSelected({ line: row.line, bar: barIndex })}
                    onChange={event => update(editChordBeat(text, row.line, barIndex, beat, event.target.value))} />
                    : <span className="sheet-chord-value" style={chars(entries[beat], true)}><span><ChordName label={entries[beat]} /></span></span>}
                  {showBeats && <i className="sheet-beat-mark" aria-hidden="true" />}
                </div>)}
              </div>
            })}
          </div>
          <div className={'sheet-edge closing' + (row.end !== '|' ? ' double' : '')} aria-hidden="true">{row.end === ':||' && <span>:</span>}</div>
        </div>)}
        </div>
        {update && <button className="button plain sheet-add-row" type="button" aria-label={'Add row to ' + section.name + ' section ' + (index + 1)} onClick={() => {
          setSelected(undefined)
          update(addChordRow(text, last.line))
        }}><Plus size={15} /> Add row</button>}
      </section>
      })
    }
  </div>
})
