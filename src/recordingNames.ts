// The list is newest first. Give the earliest entry its original label and
// reserve existing filenames so a generated label cannot hide another take.
export function recordingLabels(recordings: readonly { id: string; name: string }[]) {
  // Compare the same whitespace the browser displays, without renaming stored files.
  const displayName = (name: string) => name.trim().replace(/\s+/gu, ' ').normalize('NFC')
  const normalize = (name: string) => displayName(name).toLowerCase()
  const reserved = new Set(recordings.map(recording => normalize(recording.name)))
  const used = new Set<string>()
  const nextSuffix = new Map<string, number>()
  const labels = new Map<string, string>()
  for (const { id, name } of [...recordings].reverse()) {
    const filename = displayName(name)
    const key = normalize(filename)
    if (!used.has(key)) {
      used.add(key)
      labels.set(id, filename)
      continue
    }

    const dot = filename.lastIndexOf('.')
    const stem = dot > 0 ? filename.slice(0, dot) : filename
    const extension = dot > 0 ? filename.slice(dot) : ''
    let suffix = nextSuffix.get(key) ?? 2
    let label: string
    do {
      label = stem + ' (' + suffix++ + ')' + extension
    } while (reserved.has(normalize(label)) || used.has(normalize(label)))
    nextSuffix.set(key, suffix)
    used.add(normalize(label))
    labels.set(id, label)
  }
  return labels
}
