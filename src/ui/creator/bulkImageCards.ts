import {
  applyCreatorOperation,
  CREATOR_FALLBACK_CANVAS_HEIGHT,
  CREATOR_FALLBACK_CANVAS_WIDTH,
  MAX_SESSION_ASSET_BYTES,
  normalizeCanvasFromImageDimensions,
  type CardContentId,
  type CreatorCardLayout,
  type CreatorProject,
  type CreatorRuntime,
  type ImageDimensions,
} from '../../creator'
import { freezeCreatorProject } from '../../creator/model'
import { prepareImageAsset } from './assetImport'
import type { CreatorAssetStore } from './assetStore'
import type { CreatorSession } from './creatorSession'

/** True when a dropped file is worth offering as an image candidate (before decode). */
export function isImageCandidate(file: File): boolean {
  return (
    file.type === 'image/png' ||
    file.type === 'image/jpeg' ||
    /\.(png|jpe?g)$/i.test(file.name)
  )
}

/** Filename without its final extension, trimmed. May be empty (allowed for Card names). */
export function fileNameStem(fileName: string): string {
  return fileName.replace(/\.[^./\\]+$/, '').trim()
}

/**
 * The individual layout a Bulk Image D&D Card is created with. It is ALWAYS a
 * `customLayout` (never the Project default Template):
 *
 * - `fitToAspectRatio` on  — canvas takes the image's aspect ratio, long edge
 *   {@link normalizeCanvasFromImageDimensions} (1039); the image fills the whole
 *   canvas, `contain` so it is never cropped.
 * - `fitToAspectRatio` off — canvas is the standard 744×1039; the image fills
 *   the whole canvas, `contain`.
 */
export function imageDndCardLayout(
  dimensions: ImageDimensions,
  fitToAspectRatio: boolean,
): CreatorCardLayout {
  const canvas = fitToAspectRatio
    ? normalizeCanvasFromImageDimensions(dimensions.width, dimensions.height)
    : { width: CREATOR_FALLBACK_CANVAS_WIDTH, height: CREATOR_FALLBACK_CANVAS_HEIGHT }
  return {
    canvas: { width: canvas.width, height: canvas.height, backgroundColor: '#ffffff' },
    imageSlot: {
      bounds: { x: 0, y: 0, width: canvas.width, height: canvas.height },
      fit: 'contain',
    },
    nameField: null,
    textFields: [],
  }
}

export interface BulkImageCardsResult {
  readonly session: CreatorSession
  /** Cards actually created (one per successfully imported image, in drop order). */
  readonly added: number
  /** Image candidates that could not be imported (decode / dimension / limit / op failure). */
  readonly failed: number
}

/**
 * Bulk Image D&D — one Card per image, appended to `cardOrder` in drop order.
 * Per file the whole chain (register Asset → add Card → link image →
 * customLayout → name) is atomic: a failure at any step leaves *nothing* from
 * that file behind (no orphan Asset, no bare Card, no stray deck entry). The
 * batch itself is best-effort — valid images still import when others fail.
 *
 * Every imported Card starts at deck count 0 (its default from `addCardContent`):
 * Bulk Image import registers card *candidates* from image material, it does not
 * decide how many of each go into the deck — the user sets that in the Card list
 * (Stage 9C-8). This pairs with Stage 9C-7's "skip the 0-copy delete confirm"
 * toggle for fast pruning of unwanted image Cards.
 *
 * This path never consults `defaultTemplateId`; every created Card starts in the
 * individual-layout state. It is entirely separate from the ordinary Card editor
 * image add / replace / delete, which never touches canvas size or layout.
 */
export async function createSessionImageCards(
  session: CreatorSession,
  files: readonly File[],
  options: { readonly fitToAspectRatio: boolean },
  runtime?: Partial<CreatorRuntime>,
): Promise<BulkImageCardsResult> {
  let project: CreatorProject = session.project
  let assets: CreatorAssetStore = session.assets
  let added = 0
  let failed = 0

  for (const file of files) {
    const prepared = await prepareImageAsset(file)
    if (!prepared.ok) {
      failed += 1
      continue
    }
    const { bytes, mediaType, hash, fileName, dimensions } = prepared.asset

    const reusedAsset = Object.values(project.assets).find((asset) => asset.hash === hash)
    if (
      reusedAsset === undefined &&
      assets.totalBytes + bytes.byteLength > MAX_SESSION_ASSET_BYTES
    ) {
      failed += 1
      continue
    }

    // --- atomic per-file chain on a scratch copy of the accumulator ---
    const registered = applyCreatorOperation(
      project,
      { type: 'registerAsset', fileName, mediaType, hash },
      runtime,
    )
    if (!registered.ok || registered.outcome.type !== 'assetRegistered') {
      failed += 1
      continue
    }
    const assetId = registered.outcome.assetId

    const withCard = applyCreatorOperation(registered.state, { type: 'addCardContent' }, runtime)
    if (!withCard.ok || withCard.outcome.type !== 'cardContentAdded') {
      failed += 1
      continue
    }
    const cardContentId = withCard.outcome.cardContentId as CardContentId

    const linked = applyCreatorOperation(withCard.state, {
      type: 'setCardImageAsset',
      cardContentId,
      imageAssetId: assetId,
    })
    if (!linked.ok) {
      failed += 1
      continue
    }

    // No `setDeckEntryCount`: `addCardContent` already seats a count-0 DeckEntry,
    // and Bulk Image import deliberately leaves every Card at 0 (see the header).

    const laidOut = applyCreatorOperation(linked.state, {
      type: 'updateCardLayout',
      cardContentId,
      layout: imageDndCardLayout(dimensions, options.fitToAspectRatio),
    })
    if (!laidOut.ok) {
      failed += 1
      continue
    }

    // Card name from the filename stem (a Project-data field, not an operation).
    const named: CreatorProject = {
      ...laidOut.state,
      cardContents: {
        ...laidOut.state.cardContents,
        [cardContentId]: {
          ...laidOut.state.cardContents[cardContentId],
          name: fileNameStem(fileName),
        },
      },
    }

    // Commit this file: adopt the scratch project + register the bytes.
    project = named
    assets = assets.has(String(assetId)) ? assets : assets.withAsset(String(assetId), bytes)
    added += 1
  }

  if (added === 0) {
    return { session, added: 0, failed }
  }

  const frozen = freezeCreatorProject(project)
  return {
    session: Object.freeze({ project: frozen, assets, dirty: true }),
    added,
    failed,
  }
}
