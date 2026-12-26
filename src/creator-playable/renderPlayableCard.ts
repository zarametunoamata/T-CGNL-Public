import type { CreatorCardContent, CreatorProject } from '../creator'
import type { CreatorAssetStore } from '../ui/creator/assetStore'
import {
  planCardRender,
  requiredImageAssetIds,
  resolveCardLayout,
  type CardPngRenderer,
} from '../ui/creator/renderer'
import type { PlayableDeckBuildError } from './model'
import { validateFinishedPng } from './validatePlayableImage'

/**
 * The decode/render/hash boundary a Playable Deck build runs through. Fully
 * injectable so `buildPlayableDeck` can be tested without a real browser
 * canvas/decoder, and so the real implementation stays swappable later.
 */
export interface PlayableCardRuntime {
  /** Decodes one source Asset's bytes into a drawable image. Ownership: the caller closes it. */
  readonly decodeImage: (bytes: Uint8Array, mediaType: string) => Promise<ImageBitmap>
  readonly renderCard: CardPngRenderer
  readonly sha256: (bytes: Uint8Array) => Promise<string>
  /** Generates the finished PNG's own Asset id — never reused from a source Asset. */
  readonly createAssetId: () => string
}

export interface RenderedPlayableCard {
  readonly assetId: string
  readonly mediaType: 'image/png'
  readonly sha256: string
  readonly fileName: string
  readonly width: number
  readonly height: number
  readonly bytes: Uint8Array
}

export type RenderPlayableCardResult =
  | { readonly ok: true; readonly asset: RenderedPlayableCard }
  | { readonly ok: false; readonly error: PlayableDeckBuildError }

function failure(
  code: PlayableDeckBuildError['code'],
  message: string,
  cardContentId: string,
): RenderPlayableCardResult {
  return { ok: false, error: Object.freeze({ code, message, cardContentId }) }
}

function safeFileName(name: string): string {
  const base = name.trim().replace(/[\s\\/:*?"<>|]+/gu, '_')
  return `${base.length > 0 ? base : 'card'}.png`
}

/**
 * Renders exactly one Card to a finished, re-verified PNG Asset. Any
 * ImageBitmap decoded here is build-owned: it is always closed before this
 * function returns, on every path (success, decode failure, render failure, or
 * PNG re-verification failure) — it is never shared with a UI Preview.
 */
export async function renderPlayableCard(
  project: CreatorProject,
  card: CreatorCardContent,
  assets: CreatorAssetStore,
  runtime: PlayableCardRuntime,
  /**
   * The finished PNG's Asset id. `buildPlayableDeck` mints this in canonical
   * card order (before any await) so parallel rendering never lets Promise
   * completion order decide which Card gets which id. Omitted → minted here
   * (standalone use / tests).
   */
  assetId: string = runtime.createAssetId(),
): Promise<RenderPlayableCardResult> {
  const layout = resolveCardLayout(project, card)
  const plan = planCardRender({
    cardName: card.name,
    fields: card.fields,
    imageAssetId: card.imageAssetId,
    layout,
  })
  const requiredAssetIds = requiredImageAssetIds(plan)
  const decoded = new Map<string, ImageBitmap>()

  try {
    for (const assetId of requiredAssetIds) {
      const bytes = assets.get(assetId)
      const mediaType = project.assets[assetId]?.mediaType
      if (!bytes || !mediaType) {
        return failure(
          'ASSET_MISSING',
          `Card ${String(card.cardContentId)} references a missing Asset ${assetId}`,
          card.cardContentId,
        )
      }
      try {
        decoded.set(assetId, await runtime.decodeImage(bytes, mediaType))
      } catch {
        return failure(
          'IMAGE_DECODE_FAILED',
          `Card ${String(card.cardContentId)} image ${assetId} could not be decoded`,
          card.cardContentId,
        )
      }
    }

    const rendered = await runtime.renderCard({ plan, images: decoded, requireAllImages: true })
    if (!rendered.ok) {
      return failure(
        'CARD_RENDER_FAILED',
        `${rendered.error.code}: ${rendered.error.message}`,
        card.cardContentId,
      )
    }

    const validated = await validateFinishedPng(rendered.blob, runtime.sha256)
    if (!validated.ok) {
      return { ok: false, error: { ...validated.error, cardContentId: card.cardContentId } }
    }

    return {
      ok: true,
      asset: {
        assetId,
        mediaType: 'image/png',
        sha256: validated.result.sha256,
        fileName: safeFileName(card.name),
        width: validated.result.width,
        height: validated.result.height,
        bytes: validated.result.bytes,
      },
    }
  } finally {
    for (const bitmap of decoded.values()) {
      try {
        bitmap.close()
      } catch {
        /* best effort */
      }
    }
  }
}
