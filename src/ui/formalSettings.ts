import { asAssetId, type CardFace } from '../core'
import type { CgnldRuntimeAsset, SupportedCgnldImageMimeType } from '../import'
import { prepareImageAsset, type ImageAssetError } from './creator/assetImport'

/** Stage 8E — Formal Play Settings. Pure UI/App-owned presentation state: never mixed into Core's `TableState`. */
export type FrontDisplayMode = 'IMAGE' | 'NAME'
export type CardBorderMode = 'BLACK' | 'WHITE' | 'NONE'
/** `DIRECT` is a future (Stage 8I) option — Stage 8E shows it but never lets it become the active value. */
export type DrawMode = 'BUTTON' | 'DIRECT'

export interface FormalSettings {
  readonly backgroundImage?: CgnldRuntimeAsset
  readonly frontDisplayMode: FrontDisplayMode
  readonly cardBackImage?: CgnldRuntimeAsset
  readonly cardBackColor: string
  readonly cardBorderMode: CardBorderMode
  readonly drawMode: DrawMode
  /** The side a drawn card shows. Read at draw time, so cards already on the board and the Deck itself never change. */
  readonly drawFace: CardFace
}

/** Close to the pre-8E `.formal-board-card-surface` background, so the default look barely changes. */
const DEFAULT_CARD_BACK_COLOR = '#f6f8fb'

export function createDefaultFormalSettings(): FormalSettings {
  return {
    backgroundImage: undefined,
    frontDisplayMode: 'IMAGE',
    cardBackImage: undefined,
    cardBackColor: DEFAULT_CARD_BACK_COLOR,
    cardBorderMode: 'BLACK',
    drawMode: 'BUTTON',
    drawFace: 'back',
  }
}

export const CARD_BORDER_COLORS: Readonly<Record<CardBorderMode, string>> = {
  BLACK: '#000000',
  WHITE: '#ffffff',
  NONE: 'transparent',
}

/** Stable per-slot labels — Settings images never enter a Table/Core Asset registry, so these never need to be unique per file, only per slot. */
export const SETTINGS_BACKGROUND_ASSET_ID = asAssetId('formal-settings-background')
export const SETTINGS_CARD_BACK_ASSET_ID = asAssetId('formal-settings-card-back')

export type LoadSettingsImageResult =
  | { readonly ok: true; readonly asset: CgnldRuntimeAsset }
  | { readonly ok: false; readonly error: ImageAssetError }

/**
 * Settings background/back-image loader (§12/§21/§35) — reuses Creator's own
 * `prepareImageAsset` unchanged (single-Asset size ceiling, PNG/JPEG
 * signature sniff, header-only dimension gate; never a decode-based check),
 * then reshapes the result into a `CgnldRuntimeAsset` so it can be handed
 * straight to the existing `RuntimeAssetImage` — no new decode path and no
 * new Object URL machinery: `RuntimeAssetImage` already owns exactly one
 * display Object URL per asset object and revokes it on replace/unmount.
 */
export async function loadSettingsImage(file: Blob, assetId: string): Promise<LoadSettingsImageResult> {
  const prepared = await prepareImageAsset(file)
  if (!prepared.ok) return prepared
  return {
    ok: true,
    asset: Object.freeze({
      assetId: asAssetId(assetId),
      mimeType: prepared.asset.mediaType as SupportedCgnldImageMimeType,
      width: prepared.asset.dimensions.width,
      height: prepared.asset.dimensions.height,
      bytes: prepared.asset.bytes,
    }),
  }
}
