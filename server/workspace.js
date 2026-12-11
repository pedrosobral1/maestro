import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = process.env.MAESTRO_DATA_DIR
  ? resolve(process.env.MAESTRO_DATA_DIR)
  : fileURLToPath(new URL('../', import.meta.url))

export const recordingsDir = join(root, 'Recordings')
export const chartsDir = join(root, 'Charts')

// Local mode only: a new MAESTRO_DATA_DIR works without creating the folders by hand.
export function ensureWorkspace() {
  for (const directory of [recordingsDir, chartsDir]) mkdirSync(directory, { recursive: true, mode: 0o700 })
}
