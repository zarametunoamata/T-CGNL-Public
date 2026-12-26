import { inspectCreatorProject, type CreatorProject } from '../creator'
import type { CreatorAssetStore } from '../ui/creator/assetStore'
import { renderCardToPngBlob } from '../ui/creator/renderer'
import type {
  BuildPlayableDeckResult,
  PlayableCardContent,
  PlayableDeckBuild,
  PlayableDeckBuildError,
  PlayableImageAsset,
} from './model'
import { renderPlayableCard, type PlayableCardRuntime } from './renderPlayableCard'
import { resolvePlayableCardNames } from './playableCardNames'

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    throw new Error('Web Crypto SHA-256 is unavailable')
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

const defaultRuntime: PlayableCardRuntime = {
  decodeImage: async (bytes, mediaType) => {
    if (typeof createImageBitmap !== 'function') {
      throw new Error('createImageBitmap is unavailable')
    }
    return createImageBitmap(new Blob([bytes.slice().buffer as ArrayBuffer], { type: mediaType }))
  },
  renderCard: renderCardToPngBlob,
  sha256: sha256Hex,
  createAssetId: () => {
    if (typeof globalThis.crypto?.randomUUID !== 'function') {
      throw new Error('crypto.randomUUID is unavailable')
    }
    return globalThis.crypto.randomUUID()
  },
}

function fail(
  code: PlayableDeckBuildError['code'],
  message: string,
  cardContentId?: string,
): BuildPlayableDeckResult {
  return { ok: false, error: Object.freeze({ code, message, cardContentId }) }
}

/**
 * How many unique Cards render in parallel (Stage 9C-1A). The per-Card PNG
 * encode is the direct-play bottleneck; running a few at once hides most of
 * that latency, and the cap keeps a large deck from spiking CPU / memory or
 * over-parallelising the browser. Nothing about the OUTPUT depends on this
 * value — order, first error and id collision are all resolved afterwards
 * against the canonical card order, never Promise-completion order.
 */
export const PLAYABLE_RENDER_CONCURRENCY = 4

/**
 * Derives a read-only Playable Deck from a CreatorProject and its Asset
 * bytes. Pure and side-effect-free with respect to its inputs: the
 * CreatorProject and CreatorAssetStore are never mutated (immutable already,
 * but also never re-wrapped or written to), and `dirty` / `revision` /
 * `updatedAt` / Template / Card fields are not touched. Unique Cards render
 * with bounded parallelism ({@link PLAYABLE_RENDER_CONCURRENCY}), but the deck
 * is still assembled strictly in canonical card order: the first error in that
 * order wins, an Asset-id collision is detected the same way, and one Card
 * failing fails the whole build — no partial deck is ever returned.
 */
export async function buildPlayableDeck(
  project: CreatorProject,
  assets: CreatorAssetStore,
  runtimeOverrides: Partial<PlayableCardRuntime> = {},
): Promise<BuildPlayableDeckResult> {
  try {
    const violations = inspectCreatorProject(project)
    if (violations.length > 0) {
      return fail(
        'INVALID_PROJECT',
        'The CreatorProject fails Stage 1 validation and cannot be made playable',
      )
    }

    const runtime: PlayableCardRuntime = { ...defaultRuntime, ...runtimeOverrides }

    // Render target = every cardContentId that appears in deck.order, deduped
    // to first appearance. Because the project just passed inspectCreatorProject,
    // deck.order's occurrences already equal each DeckEntry.count exactly (the
    // DECK_ORDER_COUNT_MISMATCH / DECK_ORDER_UNKNOWN_CONTENT invariants), so a
    // count:0 Card structurally cannot appear here and every id is known. This
    // loop is still the Stage 5.5 entry-point re-check, not a blind trust.
    const uniqueContentIds: string[] = []
    const seen = new Set<string>()
    for (const contentId of project.deck.order) {
      if (!seen.has(contentId)) {
        seen.add(contentId)
        uniqueContentIds.push(contentId)
      }
    }

    // Blank Creator Card names get a deterministic `(n)` placeholder for the
    // Main / `.cgnld` boundary only (Stage 9C-1). The rendered PNG still uses
    // the raw Creator name — this never re-renders and is never written back to
    // the session. Every id in `uniqueContentIds` is a known Card (guaranteed by
    // `inspectCreatorProject` above); the loop's own `!card` guard still stands.
    const playableNameById = resolvePlayableCardNames(
      uniqueContentIds.map((contentId) => ({
        cardContentId: contentId,
        name: project.cardContents[contentId]?.name ?? '',
      })),
    )

    const cards: PlayableCardContent[] = []
    const assetsById = new Map<string, PlayableImageAsset>()

    // Ordered pre-check: a missing Card fails the build deterministically at
    // the first offending id, before any rendering starts.
    for (const contentId of uniqueContentIds) {
      if (!project.cardContents[contentId]) {
        return fail(
          'UNKNOWN_CARD',
          `deck.order references an unknown CardContent ${contentId}`,
          contentId,
        )
      }
    }

    // Render every unique Card with bounded concurrency. A worker claims the
    // next index and mints that Card's Asset id synchronously (both before its
    // first await), so `createAssetId()` call order === canonical card order no
    // matter how the renders finish. Results are stored by index; the OUTPUT is
    // assembled in the ordered pass below, never here.
    const rendered = new Array<
      Awaited<ReturnType<typeof renderPlayableCard>> | undefined
    >(uniqueContentIds.length)
    let nextIndex = 0
    let thrown: unknown
    const worker = async (): Promise<void> => {
      try {
        for (;;) {
          const index = nextIndex
          nextIndex += 1
          if (index >= uniqueContentIds.length) return
          const contentId = uniqueContentIds[index]
          const assetId = runtime.createAssetId()
          rendered[index] = await renderPlayableCard(
            project,
            project.cardContents[contentId]!,
            assets,
            runtime,
            assetId,
          )
        }
      } catch (error) {
        thrown ??= error
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(PLAYABLE_RENDER_CONCURRENCY, uniqueContentIds.length) }, () =>
        worker(),
      ),
    )
    if (thrown !== undefined) throw thrown

    // Assemble in canonical card order: first ordered render error wins, then
    // the same Asset-id collision check as before, then the card + asset.
    for (let index = 0; index < uniqueContentIds.length; index += 1) {
      const contentId = uniqueContentIds[index]
      const result = rendered[index]
      if (!result) {
        return fail('INTERNAL_BUILD_ERROR', 'Playable Deck build failed unexpectedly', contentId)
      }
      if (!result.ok) return { ok: false, error: result.error }

      // A colliding Playable Asset id would silently make an earlier Card's
      // `imageAssetId` resolve to this Card's PNG once written into the map;
      // fail the whole build rather than emit a partially-correct deck.
      if (assetsById.has(result.asset.assetId)) {
        return fail(
          'ASSET_ID_COLLISION',
          `Generated Playable Asset id ${result.asset.assetId} collides with an id already used in this build`,
          contentId,
        )
      }

      cards.push(
        Object.freeze({
          cardContentId: contentId,
          name: playableNameById.get(contentId) ?? project.cardContents[contentId]!.name,
          imageAssetId: result.asset.assetId,
        }),
      )
      assetsById.set(result.asset.assetId, Object.freeze({ ...result.asset }))
    }

    const deck: PlayableDeckBuild = Object.freeze({
      formatVersion: 1,
      projectId: project.projectId,
      projectName: project.projectName,
      cards: Object.freeze(cards),
      deckOrder: Object.freeze([...project.deck.order]),
      assets: assetsById,
    })
    return { ok: true, deck }
  } catch {
    return fail('INTERNAL_BUILD_ERROR', 'Playable Deck build failed unexpectedly')
  }
}
