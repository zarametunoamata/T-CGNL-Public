/**
 * Stage 8-4E — a process-lifetime, memory-only cache of decoded card images for
 * the Creator's list thumbnails.
 *
 * Decoding an Asset with `createImageBitmap` is by far the most expensive step
 * of building a {@link CardThumbnail}, and the same image content is drawn again
 * and again — every time the card list re-mounts (e.g. a Card-editor round trip)
 * and once per Card that shares an image. This cache keys a decoded
 * {@link ImageBitmap} by the Asset's **content hash** (never by `assetId`, so a
 * replaced image is a guaranteed miss and identical bytes across Projects are a
 * legitimate hit), so that expensive decode happens at most once per distinct
 * image while the cache holds it.
 *
 * Ownership contract:
 *   - the cache owns every *cached, live* bitmap; consumers only `drawImage()`
 *     from one and never `close()` it;
 *   - an evicted bitmap (bounded LRU) is closed by the cache;
 *   - a cleared bitmap ({@link clearCardThumbnailImageCache}) is closed by the
 *     cache;
 *   - a decode that finishes *after* a clear belongs to a superseded cache
 *     generation: it is closed immediately, never re-inserted, and never handed
 *     back to a caller as a live bitmap.
 *
 * Nothing here is persisted: no IndexedDB, no `.cgnlp`, no `localStorage`, no
 * network. A browser reload starts with an empty cache.
 */

/**
 * Upper bound on distinct decoded images held at once. Each entry is one
 * `ImageBitmap` (the natural-size decode, GPU/coarse memory only), and a very
 * large deck rarely has more distinct images than this; past the bound the
 * least-recently-used entry is evicted and its bitmap closed.
 */
export const MAX_CARD_THUMBNAIL_IMAGES = 256

/** Insertion order doubles as LRU order: `get` re-inserts to mark most-recent. */
const decoded = new Map<string, ImageBitmap>()
/** In-flight decodes, so concurrent consumers of one key share a single decode. */
const inFlight = new Map<string, Promise<ImageBitmap | null>>()

/**
 * Bumped by every {@link clearCardThumbnailImageCache} (a Project replacement).
 * A decode captures this value when it starts; if it no longer matches when the
 * decode finishes, the decode was started against a cache that has since been
 * cleared and must not repopulate the new one. Owned entirely by this module —
 * a plain consumer re-mount never touches it.
 */
let cacheGeneration = 0

function closeBitmap(bitmap: ImageBitmap): void {
  if (typeof (bitmap as ImageBitmap).close === 'function') {
    try {
      bitmap.close()
    } catch {
      /* best effort */
    }
  }
}

/** The cache key for an Asset: its content hash plus media type. */
export function cardThumbnailImageKey(hash: string, mediaType: string): string {
  return `${hash}␟${mediaType}`
}

/** A cached decoded image for `key`, marked most-recently-used, or `undefined`. */
export function getCardThumbnailImage(key: string): ImageBitmap | undefined {
  const bitmap = decoded.get(key)
  if (bitmap === undefined) return undefined
  decoded.delete(key)
  decoded.set(key, bitmap)
  return bitmap
}

/**
 * Store a *successful* decode and return the **canonical live bitmap** for
 * `key`:
 *   - key was empty        → store `bitmap`, return `bitmap`;
 *   - key already holds `bitmap` → return `bitmap` (marked most-recent);
 *   - key holds a *different* bitmap → close the newcomer, keep the incumbent,
 *     return the incumbent.
 *
 * Callers must use the returned value and discard the one they passed in — after
 * this call the passed-in bitmap may already be closed.
 */
export function putCardThumbnailImage(key: string, bitmap: ImageBitmap): ImageBitmap {
  const existing = decoded.get(key)
  if (existing !== undefined && existing !== bitmap) {
    // A different bitmap already sits here — keep it, close the newcomer, so a
    // consumer that receives this call's result keeps drawing a live bitmap.
    closeBitmap(bitmap)
    decoded.delete(key)
    decoded.set(key, existing)
    return existing
  }
  decoded.delete(key)
  decoded.set(key, bitmap)
  while (decoded.size > MAX_CARD_THUMBNAIL_IMAGES) {
    const oldestKey = decoded.keys().next().value as string
    const oldest = decoded.get(oldestKey)
    decoded.delete(oldestKey)
    if (oldest !== undefined) closeBitmap(oldest)
  }
  return bitmap
}

/**
 * Resolve a decoded image for `key`. A cache hit returns the canonical live
 * bitmap synchronously (wrapped in a resolved promise). Otherwise `produce()`
 * runs once — shared with any concurrent caller of the same key — and:
 *   - a `null` (failed) decode is returned as `null` and never cached (retryable);
 *   - a decode that completes after an intervening
 *     {@link clearCardThumbnailImageCache} is closed and returned as `null`
 *     (its cache generation is stale — it must not repopulate the new cache);
 *   - otherwise it is stored via {@link putCardThumbnailImage} and its
 *     **canonical** result (which may be a pre-existing incumbent bitmap, never a
 *     just-closed newcomer) is returned.
 */
export function resolveCardThumbnailImage(
  key: string,
  produce: () => Promise<ImageBitmap | null>,
): Promise<ImageBitmap | null> {
  const cached = getCardThumbnailImage(key)
  if (cached !== undefined) return Promise.resolve(cached)

  const running = inFlight.get(key)
  if (running !== undefined) return running

  const generationAtStart = cacheGeneration
  const pending = (async (): Promise<ImageBitmap | null> => {
    try {
      const bitmap = await produce()
      if (bitmap === null) return null
      if (generationAtStart !== cacheGeneration) {
        // The cache was cleared (Project replacement) while this decode ran.
        // This bitmap belongs to a superseded generation: close it, hand back
        // nothing, and never let it into the current cache.
        closeBitmap(bitmap)
        return null
      }
      return putCardThumbnailImage(key, bitmap)
    } finally {
      // Only retire our own in-flight slot. If the generation moved on, a clear
      // already emptied `inFlight` and a newer decode may own this key's slot —
      // leave it alone.
      if (generationAtStart === cacheGeneration) inFlight.delete(key)
    }
  })()
  inFlight.set(key, pending)
  return pending
}

/**
 * Drop every cached image, close its bitmap, and advance the cache generation so
 * that any decode already in flight cannot re-insert into the fresh cache. Used
 * when the Project itself is replaced (New Project / Library Open / `.cgnlp`
 * Load) — not on a plain consumer re-mount.
 */
export function clearCardThumbnailImageCache(): void {
  cacheGeneration += 1
  for (const bitmap of decoded.values()) closeBitmap(bitmap)
  decoded.clear()
  inFlight.clear()
}

/** Test/inspection only. */
export function cardThumbnailImageCacheSize(): number {
  return decoded.size
}

/** Test/inspection only — the current cache generation counter. */
export function cardThumbnailImageCacheGeneration(): number {
  return cacheGeneration
}
