import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import type { PlayableDeckBuild } from '../creator-playable/model'
import { CGNLD_IMPORT_LIMITS } from '../import/model'
import type { CgnldExportError, SerializeCgnldResult } from './model'
import { CGNLD_EXPORT_FORMAT_ID, CGNLD_EXPORT_FORMAT_VERSION } from './model'
import { snapshotPlayableDeck, type CgnldExportSnapshot } from './snapshotPlayableDeck'
import { validateSnapshotForExport } from './validatePlayableDeckForExport'
import { verifyPlayableAsset, type VerifiedPlayableAsset } from './verifyPlayableAsset'

export interface CgnldSerializeRuntime {
  readonly sha256: (bytes: Uint8Array) => Promise<string>
}

async function defaultSha256(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    throw new Error('Web Crypto SHA-256 is unavailable')
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

function fail(
  code: CgnldExportError['code'],
  message: string,
  extra: { readonly assetId?: string; readonly cardContentId?: string } = {},
): SerializeCgnldResult {
  return { ok: false, error: Object.freeze({ code, message, ...extra }) }
}

/** Mirrors Main's `isSafeArchivePath` (`src/import/archive.ts`) — same rules, kept local on purpose. */
function isSafeCgnldAssetPath(path: string): boolean {
  if (
    path.length === 0 ||
    path.includes('\0') ||
    path.includes('\\') ||
    path.startsWith('/') ||
    /^[A-Za-z]:/u.test(path)
  ) {
    return false
  }
  const withoutTrailingSlash = path.endsWith('/') ? path.slice(0, -1) : path
  if (withoutTrailingSlash.length === 0) return false
  return withoutTrailingSlash
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

function assetArchivePath(assetId: string): string {
  return `assets/${assetId}.png`
}

function resolveDeckName(projectName: string | null): string {
  const trimmed = (projectName ?? '').trim()
  return trimmed.length > 0 ? trimmed : '新規'
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

function buildManifestJson(
  deckName: string,
  verified: readonly VerifiedPlayableAsset[],
): string {
  return stableJson({
    formatId: CGNLD_EXPORT_FORMAT_ID,
    formatVersion: CGNLD_EXPORT_FORMAT_VERSION,
    deckName,
    assets: verified.map((asset) => ({
      assetId: asset.assetId,
      kind: 'image',
      path: assetArchivePath(asset.assetId),
      mimeType: asset.mediaType,
      sha256: asset.sha256,
    })),
  })
}

function buildCardsJson(snapshot: CgnldExportSnapshot): string {
  return stableJson({
    cards: snapshot.cards.map((card) => ({
      contentId: card.cardContentId,
      name: card.name,
      images: [card.imageAssetId],
      primaryImageIndex: 0,
    })),
  })
}

function buildDeckJson(snapshot: CgnldExportSnapshot): string {
  return stableJson({ entries: [...snapshot.deckOrder] })
}

async function writeCgnldArchive(
  jsonEntries: readonly (readonly [string, string])[],
  assets: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  // Every entry is STORE (`level: 0`), matching the `.cgnlp` Stage 2 self-
  // compatibility fix: a `.cgnld` this serializer writes always has an
  // expanded:compressed ratio of ~1 for every entry, so it can never trip
  // Main's compression-ratio import gate, however repetitive the JSON is.
  for (const [name, contents] of jsonEntries) {
    await writer.add(name, new TextReader(contents), { useWebWorkers: false, level: 0 })
  }
  for (const asset of assets) {
    await writer.add(asset.path, new Uint8ArrayReader(asset.bytes), {
      useWebWorkers: false,
      level: 0,
    })
  }
  return writer.close()
}

function safeCgnldFileName(projectName: string | null): string {
  const base = (projectName ?? '').trim().replace(/[\s\\/:*?"<>|]+/gu, '_')
  return `${base.length > 0 ? base : 'deck'}.cgnld`
}

/**
 * Converts a Stage 5.5 {@link PlayableDeckBuild} into `.cgnld v1` ZIP bytes
 * that the current Main `src/import` accepts unmodified. Never interprets a
 * CreatorProject, never resolves a Template, never decodes a source Asset,
 * never generates a runtime instanceId — all of that already happened in
 * Stage 5.5. One failing Asset or archive-limit check fails the whole export;
 * no partial ZIP is ever returned.
 *
 * Structural TOCTOU defense: the very first thing this does, synchronously
 * and before any `await`, is copy `deck` into a {@link CgnldExportSnapshot}.
 * Every step after that — structural validation, Asset re-verification, JSON
 * generation, archive-limit preflight, ZIP write — reads only the snapshot.
 * `deck` itself is never read again, so a caller mutating the live
 * `PlayableDeckBuild` (its Card array, its `deckOrder`, its Asset Map, or an
 * Asset's own `bytes`) while an `await` inside this function is in flight
 * cannot change what ends up in the archive.
 */
export async function serializePlayableDeck(
  deck: PlayableDeckBuild,
  runtimeOverrides: Partial<CgnldSerializeRuntime> = {},
): Promise<SerializeCgnldResult> {
  try {
    let snapshot: CgnldExportSnapshot
    try {
      snapshot = snapshotPlayableDeck(deck)
    } catch {
      return fail('SERIALIZE_FAILED', 'The Playable Deck could not be captured for export')
    }

    const structuralIssue = validateSnapshotForExport(snapshot)
    if (structuralIssue) return { ok: false, error: structuralIssue }

    const runtime: CgnldSerializeRuntime = { sha256: defaultSha256, ...runtimeOverrides }

    const verifiedAssets: VerifiedPlayableAsset[] = []
    const assetEntries: { readonly path: string; readonly bytes: Uint8Array }[] = []
    const usedPaths = new Set<string>()

    for (const asset of snapshot.assets) {
      const verified = await verifyPlayableAsset(asset, runtime.sha256)
      if (!verified.ok) return { ok: false, error: verified.error }

      const path = assetArchivePath(verified.result.assetId)
      if (!isSafeCgnldAssetPath(path)) {
        return fail(
          'INVALID_PLAYABLE_DECK',
          `Playable Asset ${verified.result.assetId} does not resolve to a safe archive path`,
          { assetId: verified.result.assetId },
        )
      }
      if (usedPaths.has(path)) {
        return fail(
          'ARCHIVE_PATH_COLLISION',
          `Two Playable Assets resolve to the same archive path: ${path}`,
          { assetId: verified.result.assetId },
        )
      }
      usedPaths.add(path)

      verifiedAssets.push(verified.result)
      assetEntries.push({ path, bytes: verified.result.bytes })
    }

    const deckName = resolveDeckName(snapshot.projectName)
    const jsonEntries: readonly (readonly [string, string])[] = [
      ['manifest.json', buildManifestJson(deckName, verifiedAssets)],
      ['cards.json', buildCardsJson(snapshot)],
      ['deck.json', buildDeckJson(snapshot)],
    ]

    // Preflight against Main's own archive ceilings (`src/import/model.ts`,
    // read-only import — the numbers can never silently drift out of sync).
    // JSON entries count toward the expanded total exactly like Asset bytes.
    const encoder = new TextEncoder()
    const expandedSizes = [
      ...jsonEntries.map(([, contents]) => encoder.encode(contents).byteLength),
      ...assetEntries.map((asset) => asset.bytes.byteLength),
    ]
    if (expandedSizes.length > CGNLD_IMPORT_LIMITS.maxEntries) {
      return fail(
        'ARCHIVE_LIMIT_EXCEEDED',
        `The .cgnld would contain ${expandedSizes.length} entries, over the ${CGNLD_IMPORT_LIMITS.maxEntries} limit`,
      )
    }
    const oversizedEntry = expandedSizes.find(
      (size) => size > CGNLD_IMPORT_LIMITS.maxEntryUncompressedBytes,
    )
    if (oversizedEntry !== undefined) {
      return fail(
        'ARCHIVE_LIMIT_EXCEEDED',
        `A .cgnld entry would expand to ${oversizedEntry} bytes, over the ${CGNLD_IMPORT_LIMITS.maxEntryUncompressedBytes} limit`,
      )
    }
    const totalExpanded = expandedSizes.reduce((sum, size) => sum + size, 0)
    if (totalExpanded > CGNLD_IMPORT_LIMITS.maxTotalUncompressedBytes) {
      return fail(
        'ARCHIVE_LIMIT_EXCEEDED',
        `The .cgnld would expand to ${totalExpanded} bytes, over the ${CGNLD_IMPORT_LIMITS.maxTotalUncompressedBytes} limit`,
      )
    }

    let bytes: Uint8Array
    try {
      bytes = await writeCgnldArchive(jsonEntries, assetEntries)
    } catch {
      return fail('SERIALIZE_FAILED', 'The .cgnld archive could not be written')
    }

    // Every entry is STORE, so total expanded already bounds the raw archive
    // size (compressed size == expanded size, plus small fixed ZIP directory
    // overhead) — but the actual written bytes are still checked, not assumed.
    if (bytes.byteLength > CGNLD_IMPORT_LIMITS.maxSourceBytes) {
      return fail(
        'ARCHIVE_LIMIT_EXCEEDED',
        `The .cgnld archive is ${bytes.byteLength} bytes, over the ${CGNLD_IMPORT_LIMITS.maxSourceBytes}-byte raw-size limit`,
      )
    }

    return { ok: true, bytes, fileName: safeCgnldFileName(snapshot.projectName) }
  } catch {
    return { ok: false, error: { code: 'INTERNAL_EXPORT_ERROR', message: 'The .cgnld export failed unexpectedly' } }
  }
}
