import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { hasRecordingHarmony } from './drafts.js'

const audioFilename = /\.(?:aiff?|aac|caf|flac|m4a|mp3|ogg|opus|wav|webm)$/i

export async function listRecordings(root) {
  const recordings = []
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile() && audioFilename.test(entry.name)) {
        const info = await stat(path).catch(error => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        if (!info) continue
        const modified = Math.trunc(info.mtimeMs)
        const id = JSON.stringify([entry.name, info.size, modified])
        recordings.push({ path: relative(root, path), name: entry.name, id, modified, harmony: hasRecordingHarmony(id, entry.name) })
      }
    }
  }
  await walk(root)
  return recordings.sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path))
}

function inside(root, file) {
  const name = relative(root, file)
  return name && name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name)
}

export async function recordingFile(root, name) {
  if (typeof name !== 'string' || name.split('/').some(part => !part || part.startsWith('.')) || !audioFilename.test(name)) return null
  const path = resolve(root, name)
  if (!inside(root, path)) return null
  try {
    const actualRoot = await realpath(root)
    const actual = await realpath(path)
    if (!inside(actualRoot, actual)) return null
    const info = await stat(actual)
    return info.isFile() ? { path: actual, name: basename(path), modified: Math.trunc(info.mtimeMs) } : null
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}
