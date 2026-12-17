import type { Destination, DeviceStudyItem } from './deviceStorage'
import {
  createDeviceNotebook, getDeviceRecording, listDeviceNotebooks, listDeviceRecordings,
  listDeviceStudy, saveDeviceChart, saveDeviceRecording, saveDeviceStudy,
} from './deviceStorage'
import type { CloudChart, CloudStudyItem } from './hostedStorage'
import {
  cloudPlayback, createCloudNotebook, listCloudNotebooks, listCloudRecordings,
  listCloudStudy, readCloudCharts, saveCloudChart, saveCloudStudy, uploadCloudFile, type UploadProgress,
} from './hostedStorage'
import { download } from './download'

export type StorageNotebook = { id: string; name: string }
export type StorageRecording = { id: string; name: string }
export type StorageStudyItem = {
  id: string; style: string; title: string; createdAt: number
  kind: 'file' | 'link' | 'task'; done?: boolean; url?: string
  file?: Blob; fileName?: string; fileType?: string; fileId?: string
}
export type StorageChart = CloudChart

export interface MaestroStorageAdapter {
  readonly id: Destination
  readonly label: string
  listRecordings(): Promise<StorageRecording[]>
  saveRecording(file: File, onProgress?: (progress: UploadProgress) => void): Promise<string>
  openRecording(id: string): Promise<{ url: string; chart: StorageChart }>
  exportRecording(id: string): Promise<void>
  saveChart(id: string, chart: StorageChart): Promise<StorageChart>
  listNotebooks(): Promise<StorageNotebook[]>
  createNotebook(name: string): Promise<StorageNotebook>
  listStudy(notebookId: string): Promise<StorageStudyItem[]>
  saveStudy(item: StorageStudyItem): Promise<void>
  openStudyFile(item: StorageStudyItem): Promise<void>
}

export function getStorageAdapter(id: Destination, namespace: string): MaestroStorageAdapter {
  if (id === 'device') return {
    id, label: 'this device',
    async listRecordings() {
      return (await listDeviceRecordings(namespace))
        .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
        .map(({ id, name }) => ({ id, name }))
    },
    async saveRecording(file) { return (await saveDeviceRecording(namespace, file)).id },
    async openRecording(recordingId) {
      const recording = await getDeviceRecording(namespace, recordingId)
      if (!recording) throw new Error('This recording is not stored on this device.')
      const charts = { lane: 'Recording' as const, revision: recording.revision, chart: recording.chart, settings: recording.settings }
      return { url: URL.createObjectURL(recording.audio), chart: charts }
    },
    async exportRecording(recordingId) {
      const recording = await getDeviceRecording(namespace, recordingId)
      if (!recording) throw new Error('This recording is not stored on this device.')
      download(recording.audio, recording.name)
    },
    async saveChart(recordingId, chart) {
      const saved = await saveDeviceChart(namespace, recordingId, chart.chart, chart.settings, chart.revision)
      return { ...chart, revision: saved.revision }
    },
    listNotebooks: () => listDeviceNotebooks(namespace),
    createNotebook: name => createDeviceNotebook(namespace, name),
    listStudy: notebookId => listDeviceStudy(namespace, notebookId),
    async saveStudy(item) {
      await saveDeviceStudy({ ...item, namespace } as DeviceStudyItem)
    },
    async openStudyFile(item) {
      if (!item.file) throw new Error('This file is not available in this device profile.')
      download(new File([item.file], item.fileName || item.title, { type: item.fileType || 'application/octet-stream' }), item.fileName || item.title)
    },
  }

  return {
    id, label: 'your Maestro cloud library',
    async listRecordings() { return (await listCloudRecordings()).map(({ id, name }) => ({ id, name })) },
    saveRecording: (file, onProgress) => uploadCloudFile(file, 'recording', onProgress),
    async openRecording(recordingId) {
      const [{ url }, charts] = await Promise.all([cloudPlayback(recordingId), readCloudCharts(recordingId)])
      return { url, chart: charts.find(chart => chart.lane === 'Recording') ?? { lane: 'Recording', revision: 0, chart: '', settings: {} } }
    },
    async exportRecording(recordingId) {
      const [{ url }, recordings] = await Promise.all([cloudPlayback(recordingId), listCloudRecordings()])
      const recording = recordings.find(file => file.id === recordingId)
      if (!recording) throw new Error('This recording is not in your cloud library.')
      const response = await fetch(url)
      if (!response.ok) throw new Error('Could not download this recording.')
      download(await response.blob(), recording.name)
    },
    saveChart: saveCloudChart,
    listNotebooks: () => listCloudNotebooks(),
    createNotebook: name => createCloudNotebook(name),
    async listStudy(notebookId) { return (await listCloudStudy()).filter(item => item.style === notebookId) },
    async saveStudy(item) {
      let fileId = item.fileId
      if (item.file && !fileId) fileId = await uploadCloudFile(new File([item.file], item.fileName || item.title, { type: item.fileType }), 'attachment')
      const cloudItem: CloudStudyItem = {
        id: item.id, style: item.style, title: item.title, createdAt: item.createdAt,
        kind: item.kind, done: item.done, url: item.url, fileId,
      }
      await saveCloudStudy(cloudItem)
    },
    async openStudyFile(item) {
      if (!item.fileId) throw new Error('This file is missing from the cloud library.')
      window.location.assign((await cloudPlayback(item.fileId)).url)
    },
  }
}
