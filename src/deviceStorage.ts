export type Destination = 'device' | 'cloud'
export type DeviceNotebook = { id: string; namespace?: string; name: string; createdAt: number }
export type DeviceStudyItem = {
  id: string; namespace: string; style: string; title: string; createdAt: number
  kind: 'file' | 'link' | 'task'; done?: boolean; url?: string; file?: Blob; fileName?: string; fileType?: string
}
export type DeviceRecording = {
  id: string; namespace: string; name: string; type: string; lastModified: number; createdAt: number
  audio: Blob; chart: string; revision: number; settings: Record<string, unknown>
}

const defaults: DeviceNotebook[] = [
  { id: 'flamenco', name: 'Flamenco', createdAt: 0 },
  { id: 'cumbia', name: 'Cumbia', createdAt: 1 },
  { id: 'gipsy-jazz', name: 'Gipsy Jazz', createdAt: 2 },
  { id: 'brazilian', name: 'Brazilian', createdAt: 3 },
]

function openDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('maestro-device', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      const recordings = db.createObjectStore('recordings', { keyPath: 'id' })
      recordings.createIndex('namespace', 'namespace')
      const study = db.createObjectStore('study', { keyPath: 'id' })
      study.createIndex('namespace-style', ['namespace', 'style'])
      const notebooks = db.createObjectStore('notebooks', { keyPath: 'id' })
      notebooks.createIndex('namespace', 'namespace')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function transaction<T>(storeName: string, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode)
      const request = action(tx.objectStore(storeName))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

export async function listDeviceRecordings(namespace: string) {
  return transaction<DeviceRecording[]>('recordings', 'readonly', store => store.index('namespace').getAll(namespace))
}

export async function getDeviceRecording(namespace: string, id: string) {
  return transaction<DeviceRecording | undefined>('recordings', 'readonly', store => store.get(id))
    .then(recording => recording?.namespace === namespace ? recording : undefined)
}

export async function saveDeviceRecording(namespace: string, file: File) {
  const id = crypto.randomUUID()
  const recording: DeviceRecording = {
    id, namespace, name: file.name, type: file.type || 'audio/wav', lastModified: file.lastModified,
    createdAt: Date.now(), audio: file, chart: '', revision: 0, settings: {},
  }
  await transaction('recordings', 'readwrite', store => store.put(recording))
  return recording
}

export async function saveDeviceChart(namespace: string, id: string, chart: string, settings: Record<string, unknown>, revision: number) {
  const recording = await getDeviceRecording(namespace, id)
  if (!recording) throw new Error('Recording is no longer available on this device.')
  const updated = { ...recording, chart, settings, revision: revision + 1 }
  await transaction('recordings', 'readwrite', store => store.put(updated))
  return updated
}

export async function listDeviceNotebooks(namespace: string) {
  const custom = await transaction<DeviceNotebook[]>('notebooks', 'readonly', store => store.index('namespace').getAll(namespace))
  return [...defaults, ...custom.sort((a, b) => a.createdAt - b.createdAt)]
}

export async function createDeviceNotebook(namespace: string, name: string) {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 80) throw new Error('Notebook names must be between 1 and 80 characters.')
  const current = await listDeviceNotebooks(namespace)
  if (current.some(item => item.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase())) {
    throw new Error('A notebook with that name already exists.')
  }
  const notebook = { id: crypto.randomUUID(), namespace, name: trimmed, createdAt: Date.now() }
  await transaction('notebooks', 'readwrite', store => store.put(notebook))
  return notebook
}

export async function listDeviceStudy(namespace: string, style: string) {
  const db = await openDb()
  try {
    return await new Promise<DeviceStudyItem[]>((resolve, reject) => {
      const request = db.transaction('study').objectStore('study').index('namespace-style').getAll([namespace, style])
      request.onsuccess = () => resolve((request.result as DeviceStudyItem[]).sort((a, b) => b.createdAt - a.createdAt))
      request.onerror = () => reject(request.error)
    })
  } finally { db.close() }
}

export async function saveDeviceStudy(item: DeviceStudyItem) {
  await transaction('study', 'readwrite', store => store.put(item))
}
