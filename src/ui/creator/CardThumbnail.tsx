import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { CreatorCardContent, CreatorProject } from '../../creator'
import type { CreatorAssetStore } from './assetStore'
import {
  cardThumbnailImageKey,
  getCardThumbnailImage,
  resolveCardThumbnailImage,
} from './cardThumbnailCache'
import { planCardRender, rasterizePlan, resolveCardLayout } from './renderer'

interface CardThumbnailProps {
  readonly project: CreatorProject
  readonly card: CreatorCardContent
  /** Longest edge of the rendered thumbnail, in CSS pixels. */
  readonly size?: number
  /**
   * When given, the Card's image Asset is decoded (best-effort) and drawn into
   * the thumbnail, so a list row shows the same art the editor Preview does.
   * Omit it (Template preview rows, deck view) to keep the lighter text-only
   * thumbnail.
   */
  readonly assets?: CreatorAssetStore
}

const EMPTY_IMAGES: ReadonlyMap<string, CanvasImageSource> = new Map()

async function decodeImage(bytes: Uint8Array, mediaType: string): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== 'function') return null
  try {
    return await createImageBitmap(new Blob([bytes.slice().buffer], { type: mediaType }))
  } catch {
    return null
  }
}

type ThumbImageCacheStatus = 'none' | 'hit' | 'miss'

/**
 * A small, non-interactive card render for list rows. It goes through the exact
 * same {@link planCardRender} the full preview and the Playable build use, so a
 * thumbnail can never drift into its own layout semantics.
 *
 * With no `assets` prop it draws background, name and Field text only. Given an
 * `assets` store it also decodes the Card's image Asset and draws it — a
 * shrunk-down version of the editor Preview. The decode goes through a
 * process-lifetime, content-addressed cache (see {@link resolveCardThumbnailImage}),
 * so the same image is decoded at most once while the cache holds it — a card
 * list re-mount or a second Card that reuses the image is a cache hit. The
 * cache owns every bitmap; this component only draws from one and never closes
 * it. Any missing piece (no Template, no image, an undecodable Asset, no
 * `createImageBitmap`, a failed raster) falls back to the text-only thumbnail
 * without breaking the row.
 */
export function CardThumbnail({ project, card, size = 96, assets }: CardThumbnailProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const layout = useMemo(() => resolveCardLayout(project, card), [project, card])
  const plan = useMemo(
    () =>
      planCardRender({
        cardName: card.name,
        fields: card.fields,
        imageAssetId: card.imageAssetId,
        layout,
      }),
    [card.name, card.fields, card.imageAssetId, layout],
  )

  const assetId = card.imageAssetId
  const assetMeta = assetId ? project.assets[assetId] : undefined
  const mediaType = assetMeta?.mediaType
  const hash = assetMeta?.hash
  const [images, setImages] = useState<ReadonlyMap<string, CanvasImageSource>>(EMPTY_IMAGES)
  const [cacheStatus, setCacheStatus] = useState<ThumbImageCacheStatus>('none')

  // Decode the referenced Asset off the render path, via the shared decode
  // cache. `cancelled` (set by cleanup on a dep change or unmount) is checked
  // before every state write, so a stale decode from an earlier key can never
  // win over the current one, and nothing is written after unmount. Bitmaps are
  // owned by the cache — never closed here.
  useEffect(() => {
    let cancelled = false
    const run = async (): Promise<void> => {
      if (!assets || !assetId || !mediaType || !hash) {
        setImages(EMPTY_IMAGES)
        setCacheStatus('none')
        return
      }
      const key = cardThumbnailImageKey(hash, mediaType)
      const cached = getCardThumbnailImage(key)
      if (cached !== undefined) {
        if (!cancelled) {
          setImages(new Map([[assetId, cached]]))
          setCacheStatus('hit')
        }
        return
      }
      const bytes = assets.get(assetId)
      if (!bytes) {
        if (!cancelled) {
          setImages(EMPTY_IMAGES)
          setCacheStatus('none')
        }
        return
      }
      const bitmap = await resolveCardThumbnailImage(key, () => decodeImage(bytes, mediaType))
      if (cancelled) return
      if (bitmap === null) {
        setImages(EMPTY_IMAGES)
        setCacheStatus('none')
        return
      }
      setImages(new Map([[assetId, bitmap]]))
      setCacheStatus('miss')
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [assets, assetId, mediaType, hash])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.width = plan.width
    canvas.height = plan.height
    const context = canvas.getContext('2d')
    if (!context) return
    try {
      rasterizePlan(plan, context, images)
    } catch {
      /* thumbnails are best-effort */
    }
  }, [plan, images])

  const longEdge = Math.max(plan.width, plan.height)
  const displayWidth = (plan.width / longEdge) * size
  const displayHeight = (plan.height / longEdge) * size

  // Canvas-free reflection of what this thumbnail draws, so a list row can be
  // checked without a real 2D context (jsdom) and without pixel readback.
  const planText = plan.ops
    .filter((op): op is Extract<typeof op, { kind: 'text' }> => op.kind === 'text')
    .map((op) => op.text)
    .join('|')
  const planHasImage = plan.ops.some((op) => op.kind === 'image')

  return (
    <canvas
      ref={canvasRef}
      className="creator-card-thumb"
      aria-hidden="true"
      data-has-layout={plan.hasLayout}
      data-op-count={plan.ops.length}
      data-plan-width={plan.width}
      data-plan-height={plan.height}
      data-plan-text={planText}
      data-plan-has-image={planHasImage}
      data-image-decoded={images.size > 0}
      data-thumb-image-cache={cacheStatus}
      style={{ width: `${displayWidth}px`, height: `${displayHeight}px` }}
    />
  )
}

export default CardThumbnail
