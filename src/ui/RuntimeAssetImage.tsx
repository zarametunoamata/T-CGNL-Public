import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { CgnldRuntimeAsset } from '../import'
import { acquireObjectUrl, peekObjectUrl, releaseObjectUrl, type CachedObjectUrl } from './runtimeAssetCache'

interface RuntimeAssetImageProps {
  readonly asset: CgnldRuntimeAsset
  readonly alt: string
  readonly fallback: ReactNode
  /**
   * For an owner that keeps this image hidden until it can be painted. Called
   * once this very `<img>` is loaded and decoded, or when that turns out to be
   * impossible (so the owner never waits forever). Read on mount only.
   */
  readonly onReady?: () => void
}

/**
 * Owns exactly one display-side Object URL reference and releases it on
 * replacement or unmount — independent of, and additive to, any standing
 * preload reference `FormalPlaySurface` may also hold for the same asset
 * (see `runtimeAssetCache.ts`'s own doc comment: the entry is only actually
 * revoked once every owner, preload or display, has released it).
 *
 * Runtime Asset Preload Lifecycle Blocking Fix — the previous version called
 * the CREATING cache lookup directly from the render body. That kept the
 * synchronous, no-blank-frame display this component needs, but meant an
 * aborted/uncommitted render could create a real Object URL that no commit
 * ever took ownership of, so it could never be released/revoked. Render now
 * only ever calls `peekObjectUrl` — a pure read that creates nothing — and a
 * `useLayoutEffect` (commit phase, fires synchronously before the browser
 * paints) is the ONLY place that creates+acquires a reference. On a cold
 * asset (never preloaded, so `peekObjectUrl` finds nothing yet) this costs
 * one extra internal render pass to pick up the effect's `setCached` call,
 * but — because `useLayoutEffect` runs and flushes before paint — that pass
 * is never actually painted to the screen, so there is still no user-visible
 * blank frame in practice, and the common case (an asset `FormalPlaySurface`
 * already preloaded) shows the real image on the very first render with no
 * extra pass at all.
 */
function RuntimeAssetImageComponent({ asset, alt, fallback, onReady }: RuntimeAssetImageProps) {
  const [cached, setCached] = useState<CachedObjectUrl | undefined>(() => peekObjectUrl(asset))
  const [notifyReady] = useState(() => onReady)
  const imageRef = useRef<HTMLImageElement>(null)

  useLayoutEffect(() => {
    const acquired = acquireObjectUrl(asset)
    // `acquireObjectUrl` is the only place allowed to CREATE a cache entry
    // (see `runtimeAssetCache.ts`), so a cold (never-preloaded) asset has no
    // entry for the initial `peekObjectUrl` above to find — this call is
    // what picks up that freshly created entry. It fires synchronously
    // before the browser paints (`useLayoutEffect`, not `useEffect`), so the
    // resulting re-render is never actually visible; the intentionally
    // skipped lint rule's own cascading-render concern doesn't apply to a
    // one-time, pre-paint correction like this.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCached(acquired)
    return () => {
      if (acquired) releaseObjectUrl(asset, acquired)
    }
  }, [asset])

  useLayoutEffect(() => {
    if (!notifyReady) return
    const image = imageRef.current
    // No image element (yet): only the fallback can be shown. When the effect
    // above is just about to add one, this runs again for it before the paint.
    if (!image) {
      if (!peekObjectUrl(asset)) notifyReady()
      return
    }
    if (typeof image.decode !== 'function') {
      notifyReady()
      return
    }
    image.decode().then(notifyReady, notifyReady)
  }, [asset, cached, notifyReady])

  return cached ? (
    // Hands-on fix — every usage of this shared image (background, Deck
    // back, Board Cards, Deck Browse enlarge, Settings previews) is a pure
    // display surface: any drag/selection interaction it participates in
    // (Deck drag, blank-board Pan, etc.) is this app's OWN pointer-based
    // gesture system, never the browser's native "drag this image out" or
    // text/image-selection behavior. `draggable={false}` plus explicitly
    // cancelling `dragstart` covers browsers that don't fully honor the
    // attribute alone; harmless everywhere this component is used, since
    // none of them ever relied on native image drag/selection.
    <img
      ref={imageRef}
      className="card-image"
      src={cached.source}
      alt={alt}
      // An image revealed on `onReady` has to appear together with its Card:
      // without this, Safari may still paint the Card first and the image later.
      decoding={notifyReady ? 'sync' : undefined}
      draggable={false}
      onDragStart={(event) => event.preventDefault()}
    />
  ) : (
    fallback
  )
}

/**
 * Hands-on Follow-up §30-§34 — many Board Cards displaying an image each
 * (§30: "face-up 表示にすると明確に重い") re-render this component on every
 * unrelated `FormalPlaySurface` state change (selection, a DIFFERENT
 * Card's drag/rotate/flip, View Pan/Zoom, rotation-handle proximity —
 * anything that re-renders the parent's `boardCards.map(...)` loop touches
 * every Card element, images included). `memo` skips re-invoking this
 * component's own render when neither `asset` nor `alt` changed — the ONLY
 * inputs that can ever change what actually gets displayed — so
 * `fallback`'s identity changing on every parent render (it is typically a
 * freshly-created `<strong>...</strong>` element) is safe to ignore here.
 */
export const RuntimeAssetImage = memo(
  RuntimeAssetImageComponent,
  (previous, next) => previous.asset === next.asset && previous.alt === next.alt,
)
