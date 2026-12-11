export const styles = [
  { id: 'flamenco', name: 'Flamenco' },
  { id: 'cumbia', name: 'Cumbia' },
  { id: 'gipsy-jazz', name: 'Gipsy Jazz' },
  { id: 'brazilian', name: 'Brazilian' },
] as const

export type Style = typeof styles[number]

type EntryBase = { id: string; style: Style['id']; title: string; createdAt: number }
export type StudyEntry = EntryBase & (
  { kind: 'file'; file: File } |
  { kind: 'link'; url: string } |
  { kind: 'task'; done: boolean }
)

function openNotebook() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('maestro-study', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('entries', { keyPath: 'id' }).createIndex('style', 'style')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function readEntries(style: Style['id']) {
  const notebook = await openNotebook()
  try {
    return await new Promise<StudyEntry[]>((resolve, reject) => {
      const request = notebook.transaction('entries').objectStore('entries').index('style').getAll(style)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve((request.result as StudyEntry[]).sort((a, b) => b.createdAt - a.createdAt))
    })
  } finally {
    notebook.close()
  }
}

export async function saveEntries(entries: StudyEntry[]) {
  const notebook = await openNotebook()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = notebook.transaction('entries', 'readwrite')
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
      const store = transaction.objectStore('entries')
      for (const entry of entries) store.put(entry)
    })
  } finally {
    notebook.close()
  }
}

export async function updateStudyTask(id: string, changes: { title: string } | { done: boolean }) {
  const notebook = await openNotebook()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = notebook.transaction('entries', 'readwrite')
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error ?? new Error('Task is unavailable.'))
      const store = transaction.objectStore('entries')
      const request = store.get(id)
      request.onsuccess = () => {
        const entry = request.result as StudyEntry | undefined
        if (entry?.kind === 'task') store.put({ ...entry, ...changes })
        else transaction.abort()
      }
    })
  } finally {
    notebook.close()
  }
}
