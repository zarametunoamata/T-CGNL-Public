import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { CreatorCardContent, CreatorCardLayout, CreatorProject } from '../../creator'
import type { CreatorAssetStore } from './assetStore'
import { pngFileName, triggerDownload } from './download'
import { PreviewDockControls, type PreviewDock } from './PreviewDock'
import { checkExportImages, type DecodeState } from './previewExport'
import {
  planCardRender,
  rasterizePlan,
  renderCardToPngBlob,
  requiredImageAssetIds,
  resolveCardLayout,
  type CardPngRenderer,
} from './renderer'

interface CardPreviewProps {
  readonly project: CreatorProject
  readonly card: CreatorCardContent
  readonly assets: CreatorAssetStore
  readonly busy: boolean
  readonly renderPng?: CardPngRenderer
  /**
   * When set, the preview renders this layout instead of the Card's committed
   * one — used by the Card appearance editor so its un-applied draft shows live
   * without touching the session. Card data (name / image / Field values) is
   * still read live.
   */
  readonly layoutOverride?: CreatorCardLayout | null
  /** Set by an editor on a touch layout, where the preview is pinned while scrolling (Phase 4-B). */
  readonly dock?: PreviewDock
  readonly onFeedback: (feedback: { kind: 'ok' | 'error'; message: string }) => void
}

const MAX_PREVIEW_WIDTH = 320
const EMPTY_IMAGES: ReadonlyMap<string, ImageBitmap> = new Map()

async function decodeImage(bytes: Uint8Array, mediaType: string): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== 'function') return null
  try {
    return await createImageBitmap(new Blob([bytes.slice().buffer], { type: mediaType }))
  } catch {
    return null
  }
}

export function CardPreview({
  project,
  card,
  assets,
  busy,
  renderPng = renderCardToPngBlob,
  layoutOverride,
  dock,
  onFeedback,
}: CardPreviewProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [decode, setDecode] = useState<DecodeState>({ status: 'idle' })

  const layout = useMemo(
    () => (layoutOverride !== undefined ? layoutOverride : resolveCardLayout(project, card)),
    [layoutOverride, project, card],
  )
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
  const requiredAssetIds = useMemo(() => requiredImageAssetIds(plan), [plan])

  const assetId = card.imageAssetId
  const mediaType = assetId ? project.assets[assetId]?.mediaType : undefined

  // Decode the referenced Asset. All state writes happen after a microtask, so a
  // stale result (assetId switched mid-flight) is never adopted and its bitmap is
  // closed rather than leaked.
  useEffect(() => {
    let cancelled = false
    const run = async (): Promise<void> => {
      await Promise.resolve()
      if (cancelled) return
      if (!assetId) {
        setDecode({ status: 'idle' })
        return
      }
      const bytes = assets.get(assetId)
      if (!bytes || !mediaType) {
        setDecode({ status: 'error', message: `Image bytes are unavailable for ${assetId}` })
        return
      }
      setDecode({ status: 'pending' })
      const bitmap = await decodeImage(bytes, mediaType)
      if (cancelled) {
        bitmap?.close()
        return
      }
      if (bitmap === null) {
        setDecode({ status: 'error', message: `The image could not be decoded for ${assetId}` })
        return
      }
      setDecode({ status: 'ready', images: new Map([[assetId, bitmap]]) })
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [assetId, mediaType, assets])

  // Close bitmaps once this decode result is replaced or the component unmounts.
  useEffect(() => {
    if (decode.status !== 'ready') return
    const bitmaps = [...decode.images.values()]
    return () => {
      for (const bitmap of bitmaps) bitmap.close()
    }
  }, [decode])

  const readyImages = decode.status === 'ready' ? decode.images : EMPTY_IMAGES
  const availability = checkExportImages(requiredAssetIds, decode)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.width = plan.width
    canvas.height = plan.height
    const context = canvas.getContext('2d')
    if (!context) return
    try {
      rasterizePlan(plan, context, readyImages)
    } catch {
      /* preview is best effort; Export surfaces real failures */
    }
  }, [plan, readyImages])

  async function exportPng(): Promise<void> {
    // Handler-side availability gate — never rely on the disabled attribute alone.
    const check = checkExportImages(requiredAssetIds, decode)
    if (!check.ok) {
      onFeedback({ kind: 'error', message: `${check.code}: ${check.message}` })
      return
    }

    const result = await renderPng({ plan, images: readyImages, requireAllImages: true })
    if (!result.ok) {
      onFeedback({ kind: 'error', message: `${result.error.code}: ${result.error.message}` })
      return
    }
    try {
      const url = URL.createObjectURL(result.blob)
      triggerDownload(url, pngFileName(card.name))
      onFeedback({ kind: 'ok', message: `画像を書き出しました（${pngFileName(card.name)}）` })
    } catch {
      onFeedback({
        kind: 'error',
        message: 'PNG_EXPORT_FAILED: ダウンロードを開始できませんでした',
      })
    }
  }

  const displayWidth = Math.min(MAX_PREVIEW_WIDTH, plan.width)

  return (
    <section className="creator-preview" aria-label="Preview" data-dock={dock?.size}>
      <h2>プレビュー</h2>
      <div className="creator-preview-frame">
        <canvas
          ref={canvasRef}
          data-testid="creator-preview-canvas"
          data-plan-width={plan.width}
          data-plan-height={plan.height}
          data-has-layout={plan.hasLayout}
          data-op-count={plan.ops.length}
          data-decode-status={decode.status}
          data-images-ready={availability.ok}
          style={{ width: `${displayWidth}px`, height: 'auto' }}
        />
      </div>
      {dock ? <PreviewDockControls {...dock} /> : null}
      {requiredAssetIds.length > 0 && decode.status === 'pending' ? (
        <p className="creator-meta">画像を読み込み中…</p>
      ) : null}
      {requiredAssetIds.length > 0 && decode.status === 'error' ? (
        <p className="creator-meta" data-testid="preview-decode-error">
          画像がありません。PNG出力できません。
        </p>
      ) : null}
      <button type="button" onClick={exportPng} disabled={busy || !availability.ok}>
        PNGを出力
      </button>
    </section>
  )
}

export default CardPreview
