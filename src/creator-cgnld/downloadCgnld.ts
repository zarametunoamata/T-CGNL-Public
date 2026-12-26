import { triggerDownload } from '../ui/creator/download'
import type { DownloadCgnldResult } from './model'

/**
 * Starts a browser download for already-serialized `.cgnld` bytes. Pure
 * download glue: no ZIP/schema logic, no Main Import call, no session write.
 * Reuses the existing Creator download helper's Object URL + revoke pattern.
 */
export function downloadCgnld(bytes: Uint8Array, fileName: string): DownloadCgnldResult {
  try {
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    triggerDownload(url, fileName)
    return { ok: true }
  } catch {
    return {
      ok: false,
      error: { code: 'DOWNLOAD_FAILED', message: 'Could not start the .cgnld download' },
    }
  }
}
