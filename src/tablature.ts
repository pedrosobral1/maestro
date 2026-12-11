export const meters = {
  '2/4': 2,
  '3/4': 3,
  '4/4': 4,
  '6/8': 6,
  '12-beat': 12,
} as const

export type Meter = keyof typeof meters | `${number}-beat`

export function beatsInMeter(meter: Meter) {
  return meter.endsWith('-beat') ? Number.parseInt(meter, 10) : meters[meter as keyof typeof meters]
}

function legacyTabBlock(meter: Meter) {
  const count = beatsInMeter(meter)
  const bars = count === 12 ? 1 : 2
  const beatLabels = Array.from({ length: count }, (_, beat) => String(beat + 1).padEnd(4)).join('')
  const counts = '  |' + (beatLabels + '|').repeat(bars)
  const strings = ['e', 'B', 'G', 'D', 'A', 'E'].map(pitch => pitch + ' |' + ('-'.repeat(count * 4) + '|').repeat(bars))
  return [
    '### Guitar tab · ' + (meter === '12-beat' ? '12-beat compás' : meter),
    '',
    '```text',
    counts,
    ...strings,
    '```',
  ].join('\n')
}

export const meterOptions = Object.keys(meters) as Meter[]

export function meterLabel(meter: Meter) {
  return meter.endsWith('-beat') ? meter + ' compás' : meter
}

export type StartBar = '|' | '||' | '|:'
export type EndBar = '|' | '||' | ':||'
type ChordRow = { line: number; bars: string[]; start: StartBar; end: EndBar }

function rowText(bars: string[], start: StartBar = '|', end: EndBar = '|') {
  return start + ' ' + bars.join(' | ') + ' ' + end
}

function readRow(value: string, line: number): ChordRow {
  const start = value.startsWith('|:') ? '|:' : value.startsWith('||') ? '||' : '|'
  const end = value.endsWith(':||') ? ':||' : value.endsWith('||') ? '||' : '|'
  const bars = value.slice(start.length, -end.length).split('|').map(bar => bar.replace(/^ /, '').replace(/ $/, ''))
  return { line, bars, start, end }
}

export function chordSection(meter: Meter, name = 'Intro') {
  const row = rowText(['', '', '', ''])
  return ['### ' + name + ' · ' + meterLabel(meter), '', '```text', row, row, '```'].join('\n')
}

export function readChordSheet(text: string) {
  const sections: { name: string; meter: Meter; line: number; rows: ChordRow[] }[] = []
  let section: (typeof sections)[number] | undefined
  for (const [line, value] of text.split('\n').entries()) {
    if (value.startsWith('### ')) {
      section = undefined
      const heading = /^### (.+) · (2\/4|3\/4|4\/4|6\/8|(?:[1-9]|1[0-6])-beat compás)$/.exec(value.trimEnd())
      if (heading) {
        section = { name: heading[1], meter: heading[2].replace(/ compás$/, '') as Meter, line, rows: [] }
        sections.push(section)
      }
    } else if (section && value.startsWith('|') && value.endsWith('|')) {
      section.rows.push(readRow(value, line))
    }
  }
  return sections.filter(item => item.rows.length > 0)
}

export function editChordBar(text: string, line: number, bar: number, chord: string) {
  const lines = text.split('\n')
  const row = readRow(lines[line], line)
  row.bars[bar] = chord.replaceAll('|', '').replace(/[\r\n]/g, ' ')
  lines[line] = rowText(row.bars, row.start, row.end)
  return lines.join('\n')
}

const beatSeparator = ' · '

export function chordBeats(bar: string) {
  return bar === '%' ? [] : bar.split(beatSeparator)
}

export function editChordBeat(text: string, line: number, bar: number, beat: number, chord: string) {
  const row = readRow(text.split('\n')[line], line)
  const entries = chordBeats(row.bars[bar])
  while (entries.length <= beat) entries.push('')
  entries[beat] = chord.replaceAll('·', '')
  while (entries.length && entries.at(-1) === '') entries.pop()
  return editChordBar(text, line, bar, entries.join(beatSeparator))
}

export function editBarline(text: string, line: number, marks: { start?: StartBar; end?: EndBar }) {
  const lines = text.split('\n')
  const row = readRow(lines[line], line)
  lines[line] = rowText(row.bars, marks.start ?? row.start, marks.end ?? row.end)
  return lines.join('\n')
}

export function addChordRow(text: string, line: number) {
  const lines = text.split('\n')
  const last = readRow(lines[line], line)
  lines.splice(line, 1, rowText(last.bars, last.start), rowText(['', '', '', ''], '|', last.end))
  return lines.join('\n')
}

export function moveChordRow(text: string, sourceLine: number, destinationLine: number) {
  const sections = readChordSheet(text)
  const source = sections.find(item => item.rows.some(row => row.line === sourceLine))
  const destination = sections.find(item => item.line === destinationLine)
  if (!source || !destination || source === destination) return text
  const lines = text.split('\n')
  const row = source.rows.find(item => item.line === sourceLine)!
  const last = destination.rows[destination.rows.length - 1]
  const remaining = source.rows.filter(item => item !== row)
  if (remaining.length) {
    const first = remaining[0]
    const end = remaining[remaining.length - 1]
    lines[first.line] = rowText(first.bars, source.rows[0].start, first.end)
    lines[end.line] = rowText(end.bars, first === end ? source.rows[0].start : end.start, source.rows.at(-1)!.end)
  } else {
    lines[sourceLine] = rowText(row.bars.map(() => ''), row.start, row.end)
  }
  lines.splice(last.line, 1, rowText(last.bars, last.start), rowText(row.bars, '|', last.end))
  if (remaining.length) lines.splice(sourceLine + (last.line < sourceLine ? 1 : 0), 1)
  return lines.join('\n')
}

export function formatChordSection(name: string, meter: Meter, bars: string[]) {
  const rows = Array.from({ length: Math.ceil(bars.length / 4) }, (_, index) => rowText(bars.slice(index * 4, index * 4 + 4)))
  return ['### ' + name + ' · ' + meterLabel(meter), '', '```text', ...rows, '```'].join('\n')
}

export function fillIntro(text: string, meter: Meter, bars: string[]) {
  const intro = readChordSheet(text).find(section => section.name.toLowerCase() === 'intro')
  if (!intro) {
    return text.trimEnd() + '\n\n' + formatChordSection('Intro', meter, bars) + '\n'
  }

  const lines = text.split('\n')
  const last = intro.rows.at(-1)!
  let index = 0
  for (const row of intro.rows) {
    const filled = row.bars.map(bar => {
      const estimate = bars[index++] ?? ''
      return bar.trim() ? bar : estimate
    })
    lines[row.line] = rowText(filled, row.start, row === last && index < bars.length ? '|' : row.end)
  }
  const extra = []
  for (; index < bars.length; index += 4) {
    extra.push(rowText(bars.slice(index, index + 4), '|', index + 4 >= bars.length ? last.end : '|'))
  }
  lines.splice(last.line + 1, 0, ...extra)
  return lines.join('\n')
}

export function prepareChordSheet(text: string) {
  const upgraded = meterOptions.reduce((draft, meter) => draft.replaceAll(legacyTabBlock(meter), chordSection(meter)), text)
  if (readChordSheet(upgraded).length) return upgraded
  if (!upgraded.trim()) return harmonyStarter
  return upgraded.trimEnd() + '\n\n' + chordSection('4/4') + '\n'
}

export const harmonyStarter = 'Sounding key (estimate): —\nCapo: Unspecified\n\n' + chordSection('4/4') + '\n'
