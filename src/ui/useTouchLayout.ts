import { useSyncExternalStore } from 'react'

/**
 * Phase 4-A — the ONE switch for Formal Play's touch layout, shared by the
 * markup and (through the `touch-layout` class) the stylesheet. A device whose
 * primary pointer is a finger matches; so does a phone-sized screen that has a
 * touch panel but reports some other primary pointer. A mouse-driven PC never
 * matches, whatever its window size, so its markup and styles stay as they were.
 */
export const TOUCH_LAYOUT_QUERY =
  '(pointer: coarse), (any-pointer: coarse) and (max-width: 600px), (any-pointer: coarse) and (max-height: 500px)'

function queryList(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(TOUCH_LAYOUT_QUERY)
    : null
}

function subscribe(onChange: () => void): () => void {
  const list = queryList()
  list?.addEventListener('change', onChange)
  return () => list?.removeEventListener('change', onChange)
}

function getSnapshot(): boolean {
  return queryList()?.matches ?? false
}

export function useTouchLayout(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}
