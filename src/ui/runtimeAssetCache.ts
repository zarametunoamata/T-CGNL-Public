import type { CgnldRuntimeAsset } from '../import'

/**
 * Hands-on Follow-up 3 (Card Back Switch Latency, then the Runtime Asset
 * Preload Lifecycle Blocking Fix) — the shared Object URL cache/reference-
 * counting and the preload/decode-ahead API, split out of
 * `RuntimeAssetImage.tsx` into their own non-component module purely so that
 * file can stay "components only" (`react-refresh/only-export-components` —
 * Fast Refresh needs every export from a component file to itself be a
 * component). `FormalPlaySurface.tsx` calls `retainPreloadedAsset` (never
 * releasing a specific asset until it explicitly falls out of scope);
 * `RuntimeAssetImage.tsx` calls `peekObjectUrl`/`acquireObjectUrl`/
 * `releaseObjectUrl` for its own, separate display-side ownership — all
 * backed by the SAME module-level cache either way, so an asset stays alive
 * as long as ANY owner (preload or a mounted display) still holds a
 * reference to it, and is revoked exactly once every owner has released it.
 */

export interface CachedObjectUrl {
  readonly source: string
  readonly revoke: () => void
  references: number
}

const objectUrlCache = new WeakMap<CgnldRuntimeAsset, CachedObjectUrl>()

/**
 * A pure, read-only cache lookup — NEVER creates an entry and never touches
 * `references`. Blocking-fix §13/§14 — the previous design called the
 * creating lookup directly from a component's render body, which meant an
 * aborted/uncommitted render could create a real `Blob`+Object URL that
 * nothing would ever own or revoke (a WeakMap entry with zero references
 * simply sits there — harmless in JS-heap terms, but the underlying
 * `blob:` URL itself leaks until page unload, since nothing NOT tied to a
 * commit called `revokeObjectURL` for it). Reading the cache is still safe to
 * do from render (it creates nothing to leak), so `RuntimeAssetImage` uses
 * this for its synchronous first-paint value; only `acquireObjectUrl` below
 * (always called from a commit-phase effect, never render) is allowed to
 * create a new entry.
 */
export function peekObjectUrl(asset: CgnldRuntimeAsset): CachedObjectUrl | undefined {
  return objectUrlCache.get(asset)
}

function createObjectUrl(asset: CgnldRuntimeAsset): CachedObjectUrl | undefined {
  if (
    typeof globalThis.URL?.createObjectURL !== 'function' ||
    typeof globalThis.URL?.revokeObjectURL !== 'function'
  ) {
    return undefined
  }

  const blob = new Blob([asset.bytes.slice().buffer], { type: asset.mimeType })
  const source = globalThis.URL.createObjectURL(blob)
  const revokeObjectUrl = globalThis.URL.revokeObjectURL.bind(globalThis.URL)
  const created: CachedObjectUrl = {
    source,
    references: 0,
    revoke: () => revokeObjectUrl(source),
  }
  objectUrlCache.set(asset, created)
  return created
}

/**
 * The ONLY function allowed to create a new cache entry — always called from
 * a commit-phase effect (never a render body, see `peekObjectUrl` above),
 * and always paired with a matching `releaseObjectUrl` from whichever owner
 * acquired it (a preload retain, or a displaying `RuntimeAssetImage`).
 * Multiple independent owners of the SAME asset simply add to the same
 * `references` count — the entry is revoked only once every owner has
 * released it (Blocking-fix §2/§9).
 */
export function acquireObjectUrl(asset: CgnldRuntimeAsset): CachedObjectUrl | undefined {
  const cached = objectUrlCache.get(asset) ?? createObjectUrl(asset)
  if (cached) cached.references += 1
  return cached
}

/** Releases one owner's reference; revokes and evicts the entry once the last owner has let go. */
export function releaseObjectUrl(asset: CgnldRuntimeAsset, cached: CachedObjectUrl): void {
  cached.references -= 1
  if (cached.references === 0) {
    objectUrlCache.delete(asset)
    cached.revoke()
  }
}

/**
 * Tracks which assets have already had a decode KICKED OFF, so preloading
 * the same shared asset from several Board Cards (e.g. every Card using the
 * same Card Back image) never triggers a redundant decode. Module-level,
 * never Core/Import-Export state — purely a browser-side hint, reset for
 * free on a full page reload. A `WeakSet` holds no strong reference to the
 * asset, so it never keeps an otherwise-unreferenced asset (or its decode
 * status) alive on its own.
 */
const decodeStarted = new WeakSet<CgnldRuntimeAsset>()

function beginDecode(asset: CgnldRuntimeAsset, cached: CachedObjectUrl): void {
  if (decodeStarted.has(asset)) return
  decodeStarted.add(asset)
  if (typeof Image === 'undefined') return
  const image = new Image()
  image.src = cached.source
  // `decode()` resolves once the bitmap is fully decoded and ready to paint
  // — exactly the cost users felt as "lag" on a face's first-ever display.
  // A rejection (unsupported browser, or a decode aborted for a reason that
  // no longer matters by the time anyone reads it) is harmless: the image
  // simply decodes on its own first real display instead, exactly as it did
  // before this preload existed.
  image.decode?.().catch(() => {
    // best-effort only — see above.
  })
}

/** An explicit, releasable handle on a preloaded asset — see `retainPreloadedAsset`. */
export interface PreloadHandle {
  /** Idempotent — safe to call more than once; only the first call has any effect. */
  release(): void
}

/**
 * Blocking-fix §3/§7-§10 — explicit ownership for a preload, replacing the
 * old fire-and-forget `preloadRuntimeAsset` (which called the REFERENCE-
 * COUNTED `acquireObjectUrl` but had no matching release, so every preloaded
 * asset's Object URL was retained for the rest of the page's life no matter
 * what later happened to it — never revoked on a Settings Card Back change,
 * a Card's removal, or a fresh Import/session replacement).
 *
 * Proactively ensures this asset's Object URL exists, asks the browser to
 * fully DECODE it ahead of time (idempotent per asset identity, see
 * `decodeStarted` above), and returns a handle whose `release()` gives back
 * this specific standing reference once the caller no longer needs the asset
 * preloaded — e.g. `FormalPlaySurface`'s own preload effect releases a
 * Card Back image's handle once Settings switches away from it and no Board
 * Card's front image is the same asset. The asset's Object URL is only
 * actually revoked once ALL owners (this preload AND every mounted
 * `RuntimeAssetImage` currently displaying it) have released their own
 * reference — see `runtimeAssetCache.ts`'s own module doc comment.
 *
 * Never inserts anything into the DOM (§14 — no need to keep two faces
 * permanently rendered) and safe to call for an asset nothing ever ends up
 * displaying (a released, never-shown preload just costs one decode).
 */
export function retainPreloadedAsset(asset: CgnldRuntimeAsset | undefined): PreloadHandle | undefined {
  if (!asset) return undefined
  const cached = acquireObjectUrl(asset)
  if (!cached) return undefined
  beginDecode(asset, cached)

  let released = false
  return {
    release: () => {
      if (released) return
      released = true
      releaseObjectUrl(asset, cached)
    },
  }
}
