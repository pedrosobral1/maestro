import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = process.env.MAESTRO_DATA_DIR
  ? resolve(process.env.MAESTRO_DATA_DIR)
  : fileURLToPath(new URL('../', import.meta.url))

export const recordingsDir = join(root, 'Recordings')
export const chartsDir = join(root, 'Charts')
