import { audioFingerprint } from './arrangementFile'
import type { Lane } from './arrangementFile'

export type CloudFile = { id: string; kind: 'recording' | 'attachment'; name: string; content_type?: string; bytes?: number }
export type CloudNotebook = { id: string; name: string }
export type CloudStudyItem = {
  id: string; style: string; title: string; createdAt: number
  kind: 'file' | 'link' | 'task'; fileId?: string; url?: string; done?: boolean
}
export type CloudChart = { lane: Lane; revision: number; chart: string; settings: Record<string, unknown> }

async function parse<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new Error(result?.error || 'The request could not finish.')
  return result as T
}

export async function cloudRequest<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  return parse<T>(await fetch('/api/library' + path, {
    method,
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
    cache: 'no-store',
  }))
}

export async function uploadDeviceAudio<T>(path: string, audio: Blob, contentType: string): Promise<T> {
  return parse<T>(await fetch('/api/library' + path, {
    method: 'POST', body: audio, headers: { 'Content-Type': contentType }, cache: 'no-store',
  }))
}

export type UploadProgress = { sent: number; total: number }

function putWithProgress(url: string, headers: Record<string, string> | undefined, file: File,
  onProgress?: (progress: UploadProgress) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', url)
    for (const [name, value] of Object.entries(headers ?? {})) request.setRequestHeader(name, value)
    request.upload.onprogress = event => onProgress?.({ sent: event.loaded, total: event.lengthComputable ? event.total : file.size })
    request.onload = () => request.status >= 200 && request.status < 300 ? resolve()
      : reject(new Error('The file upload did not finish (storage answered ' + request.status + '). Try again.'))
    request.onerror = () => reject(new Error('The connection dropped during the upload. Check your network and try again.'))
    request.onabort = () => reject(new Error('The upload was cancelled.'))
    request.send(file)
  })
}

export async function uploadCloudFile(file: File, kind: CloudFile['kind'], onProgress?: (progress: UploadProgress) => void) {
  if (!file.size || file.size > 100 * 1024 * 1024) throw new Error('Choose a file under 100 MB.')
  const contentType = file.type || (kind === 'recording' ? 'audio/wav' : 'application/octet-stream')
  if (kind === 'recording' && !contentType.startsWith('audio/')) throw new Error('Choose a supported audio file.')
  const hex = await audioFingerprint(file)
  const bytes = new Uint8Array(hex.match(/../g)?.map(byte => Number.parseInt(byte, 16)) ?? [])
  let binary = ''
  for (let index = 0; index < bytes.length; index++) binary += String.fromCharCode(bytes[index])
  const sha256 = btoa(binary)
  const result = await cloudRequest<{ id: string; upload?: string; uploadHeaders?: Record<string, string> }>('/files', 'POST', {
    name: file.name, kind, contentType, bytes: file.size, sha256,
  })
  if (result.upload) {
    onProgress?.({ sent: 0, total: file.size })
    await putWithProgress(result.upload, result.uploadHeaders, file, onProgress)
    await cloudRequest('/files/' + result.id + '/complete', 'POST')
  }
  return result.id
}

export async function listCloudRecordings() {
  const files = await cloudRequest<CloudFile[]>('/files')
  return files.filter(file => file.kind === 'recording')
}

export async function readCloudCharts(id: string) {
  return cloudRequest<CloudChart[]>('/files/' + id + '/charts')
}

export async function saveCloudChart(id: string, chart: CloudChart) {
  return cloudRequest<CloudChart>('/files/' + id + '/charts/' + chart.lane, 'PUT', chart)
}

export async function cloudPlayback(id: string) {
  return cloudRequest<{ url: string }>('/files/' + id + '/playback')
}

export async function listCloudNotebooks() {
  return cloudRequest<CloudNotebook[]>('/study/notebooks')
}

export async function createCloudNotebook(name: string) {
  return cloudRequest<CloudNotebook>('/study/notebooks', 'POST', { name })
}

export async function listCloudStudy() {
  return cloudRequest<CloudStudyItem[]>('/study')
}

export async function saveCloudStudy(item: CloudStudyItem) {
  return cloudRequest<void>('/study/' + item.id, 'PUT', item)
}

export async function cloudStudyAttachment(fileId: string) {
  return cloudPlayback(fileId)
}
