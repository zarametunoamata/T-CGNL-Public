/**
 * Starts a browser download for an object URL, then revokes it. The browser
 * cannot report whether the file actually reached disk, so callers treat the
 * click as the commit point.
 */
export function triggerDownload(url: string, fileName: string): void {
  if (typeof document === 'undefined') return
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* best effort */
    }
  }, 0)
}

/** Filesystem-safe `.png` name derived from a Card name, with a fallback. */
export function pngFileName(cardName: string): string {
  const base = cardName.trim().replace(/[\s\\/:*?"<>|]+/gu, '_')
  return `${base.length > 0 ? base : 'creator-card'}.png`
}
