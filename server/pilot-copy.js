import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { draftLocation, readExistingDrafts } from './drafts.js'
import { recordingFile } from './recordings.js'
import { recordingsDir } from './workspace.js'

async function hash(path) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('hex')
}

async function copyPilot(destination, relativePath) {
  const source = await recordingFile(recordingsDir, relativePath)
  if (!source) throw new Error('Choose a recording by its path relative to the current Recordings folder.')
  const title = source.name.replace(/\.[a-z\d]+$/i, '')
  const info = await stat(source.path)
  const sourceId = JSON.stringify([source.name, info.size, Math.trunc(info.mtimeMs)])
  const sourceHash = await hash(source.path)
  const charts = readExistingDrafts(sourceId, source.name)
  const demo = relativePath === 'Tangos_general_1st.m4a'
  const demoCharts = demo ? readExistingDrafts('tangos-first', source.name, true) : {}
  if (!Object.keys(charts).length && !Object.keys(demoCharts).length) {
    throw new Error('Choose a recording with a saved Maestro chart so the pilot can verify the match.')
  }

  const root = resolve(destination)
  await mkdir(root, { mode: 0o700 })
  try {
    const target = join(root, 'Recordings', relativePath)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await cp(source.path, target, { preserveTimestamps: true, force: false, errorOnExist: true })
    const copied = await stat(target)
    if (copied.size !== info.size || await hash(target) !== sourceHash || await hash(source.path) !== sourceHash) {
      throw new Error('The audio changed during the copy or failed verification.')
    }
    const targetId = JSON.stringify([source.name, copied.size, Math.trunc(copied.mtimeMs)])
    const targetCharts = join(root, 'Charts')
    let count = 0
    for (const [set, chartId, chartTitle] of [[charts, targetId, title], [demoCharts, 'tangos-first', 'Tangos general']]) {
      for (const [lane, text] of Object.entries(set)) {
        const { directory, path } = draftLocation(lane, chartId, chartTitle, targetCharts)
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await writeFile(path, text, { flag: 'wx', mode: 0o600 })
        if (await readFile(path, 'utf8') !== text) throw new Error('A copied chart failed verification.')
        count++
      }
    }
    process.stdout.write(`Verified one recording and ${count} chart(s) in ${root}\n`)
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(cleanupError => {
      process.stderr.write(`Could not remove the incomplete pilot folder: ${cleanupError.message}\n`)
    })
    throw error
  }
}

const [destination, relativePath, ...extra] = process.argv.slice(2)
try {
  if (!destination || !relativePath || extra.length) {
    throw new Error('Usage: npm run pilot:copy -- <new destination folder> <recording path within Recordings>')
  }
  await copyPilot(destination, relativePath)
} catch (error) {
  process.stderr.write(error.code === 'EEXIST' ? 'The pilot needs a new destination folder. Existing files were kept.\n' : error.message + '\n')
  process.exitCode = 1
}
