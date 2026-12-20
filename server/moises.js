const api = 'https://api.music.ai/v1'
const maxDuration = 4 * 60 * 60
const time = value => typeof value === 'number' && value >= 0 && value <= maxDuration
const chordLabel = /^(?:N|[A-G][#b]?[a-zA-Z0-9#b+°øΔ(),-]{0,24}(?:\/[A-G][#b]?)?)$/

export function normalizeMoises({ chordMap, key, beatMap, bpm }) {
  if (!Array.isArray(chordMap) || chordMap.length > 15_000) throw new Error('Invalid chord map.')
  const chords = chordMap.map(({ start, end, chord }) => {
    if (!time(start) || !time(end) || end <= start || typeof chord !== 'string' || !chordLabel.test(chord)) {
      throw new Error('Invalid chord annotation.')
    }
    return { start, end, chord }
  }).sort((a, b) => a.start - b.start)
  if (!chords.some(entry => entry.chord !== 'N')) return null

  const events = []
  function add(time, label) {
    if (events.at(-1)?.label !== label) events.push({ id: String(events.length), time, label })
  }
  let end = 0
  for (const entry of chords) {
    if (entry.start < end) throw new Error('Overlapping chord annotations.')
    if (entry.start > end) add(end, 'N')
    add(entry.start, entry.chord)
    end = entry.end
  }
  add(end, 'N')

  const match = typeof key === 'string' && /^([A-G][#b♯♭]?) (major|minor)$/i.exec(key.trim())
  const times = Array.isArray(beatMap) && beatMap.length <= 15_000 ? beatMap.map(beat => beat?.start ?? beat) : []
  const beatGrid = typeof bpm === 'number' && bpm >= 20 && bpm <= 360 && times.length >= 4
    && times.every((value, index) => time(value) && (!index || value > times[index - 1]))
    ? { bpm, times, duration: Math.max(end, times.at(-1) + 60 / bpm) } : null
  return {
    detector: 'Moises', events,
    key: match ? { note: match[1], mode: match[2].toLowerCase(), alternative: null } : null,
    beatGrid,
    ...(beatGrid ? {} : { beatError: 'Moises did not return a usable beat grid.' }),
  }
}

async function readText(response, maxBytes = 2 * 1024 * 1024) {
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Music AI request failed.')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > maxBytes) throw new Error('Music AI output exceeded the size limit.')
      text += decoder.decode(value, { stream: true })
    }
  } finally { await reader.cancel() }
}

export function createMoises({ apiKey, workflow, input = 'inputUrl',
  outputOrigin = 'https://cdn.music.ai', request = fetch }) {
  const origin = new URL(outputOrigin)
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') {
    throw new Error('Set the Music AI output origin to an HTTPS origin.')
  }
  const call = (path, body) => request(api + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { Authorization: apiKey, 'Content-Type': 'application/json' } : { Authorization: apiKey },
    body: body && JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  }).then(readText).then(JSON.parse)

  async function output(value) {
    if (typeof value !== 'string') return value
    if (value.startsWith('https://')) {
      const url = new URL(value)
      if (url.origin !== origin.origin || url.username || url.password) throw new Error('Unexpected Music AI output origin.')
      const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
      value = await readText(response)
    }
    if (/^\s*"/.test(value)) return JSON.parse(value)
    if (/^\s*[\[{]/.test(value)) return JSON.parse(value)
    return value
  }

  return {
    async upload(audio, contentType) {
      const { uploadUrl, downloadUrl } = await call('/upload')
      function storageUrl(value) {
        const url = new URL(value)
        if (url.origin !== 'https://storage.googleapis.com' || url.username || url.password) {
          throw new Error('Unexpected Music AI upload origin.')
        }
        return url
      }
      const upload = storageUrl(uploadUrl)
      const download = storageUrl(downloadUrl)
      const response = await request(upload, {
        method: 'PUT', body: audio, headers: { 'Content-Type': contentType },
        redirect: 'error', signal: AbortSignal.timeout(30_000),
      })
      await response.body?.cancel()
      if (!response.ok) throw new Error('Music AI audio upload failed.')
      return download.href
    },
    async submit(audioUrl) {
      const { id } = await call('/job', { name: 'Maestro harmony', workflow, params: { [input]: audioUrl } })
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error('Invalid Music AI job ID.')
      return id
    },
    async status(id) {
      const job = await call('/job/' + encodeURIComponent(id))
      if (['QUEUED', 'STARTED', 'FAILED'].includes(job.status)) return { status: job.status }
      if (job.status !== 'SUCCEEDED' || !job.result) throw new Error('Invalid Music AI job status.')
      const { chordMap, key, beatMap, bpm } = job.result
      const [chords, tonalKey, beats, tempo] = await Promise.all([chordMap, key, beatMap, bpm].map(output))
      return { status: 'SUCCEEDED', result: normalizeMoises({
        chordMap: chords, key: tonalKey, beatMap: beats, bpm: typeof tempo === 'string' ? Number(tempo) : tempo,
      }) }
    },
  }
}
