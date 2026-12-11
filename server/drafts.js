import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { merge } from 'node-diff3'

import { chartsDir } from './workspace.js'
const labels = { a: 'Maestro draft', b: 'File on disk' }
const limit = 250_000

export function draftLocation(lane, id, title, root = chartsDir) {
  const stem = title.replace(/[^\p{L}\p{N} _-]/gu, '-').trim().slice(0, 60) || 'Untitled'
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 12)
  const filename = `${stem} - ${lane === 'Recording' ? 'Harmony' : 'Chart'} - ${hash}.md`
  const directory = join(root, lane)
  return { directory, path: join(directory, filename), displayPath: `Charts/${lane}/${filename}` }
}

export function readExistingDrafts(id, filename, demo = false) {
  const title = demo ? 'Tangos general' : filename.replace(/\.[a-z\d]+$/i, '')
  return Object.fromEntries(['Recording', 'Analysis'].flatMap(lane => {
    const { path } = draftLocation(lane, id, title)
    try {
      return [[lane, readFileSync(path, 'utf8')]]
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return []
    }
  }))
}

export function hasRecordingHarmony(id, filename) {
  return existsSync(draftLocation('Recording', id, filename.replace(/\.[a-z\d]+$/i, '')).path)
}

export function editDraft(req, res) {
  const { lane, id, title, initial = '', base, text } = req.body ?? {}
  if (!['Recording', 'Analysis'].includes(lane) || typeof id !== 'string' || !id || id.length > 1024
    || typeof title !== 'string' || typeof initial !== 'string' || initial.length > limit
    || (text !== undefined && (typeof text !== 'string' || typeof base !== 'string' || text.length > limit || base.length > limit))) {
    return res.status(400).json({ error: 'Invalid or oversized Markdown draft.' })
  }

  const { directory, path, displayPath } = draftLocation(lane, id, title)
  try {
    mkdirSync(directory, { recursive: true })
    try {
      writeFileSync(path, initial, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    const current = readFileSync(path, 'utf8')
    if (text === undefined || text === current) return res.json({ text: current, path: displayPath })
    const result = base === current ? { conflict: false, result: text.split('\n') }
      : merge(text.split('\n'), base.split('\n'), current.split('\n'), { label: labels })
    const combined = result.result.join('\n')
    if (result.conflict) return res.json({ text: current, path: displayPath, conflict: combined })
    const staged = join(directory, '.maestro-' + randomUUID())
    try {
      writeFileSync(staged, combined, { flag: 'wx', mode: 0o600 })
      if (readFileSync(path, 'utf8') !== current) {
        return res.status(409).json({ error: 'The file changed on disk. Maestro will retry the merge.' })
      }
      renameSync(staged, path)
    } finally {
      try { unlinkSync(staged) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    return res.json({ text: combined, path: displayPath })
  } catch (error) {
    console.error(error)
    res.status(500).json({ error: 'Could not open or save the Markdown file in the Flamenco Charts folder.' })
  }
}
