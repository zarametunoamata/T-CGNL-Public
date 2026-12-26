import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js'
import type { PlayableCardContent, PlayableDeckBuild, PlayableImageAsset } from '../../src/creator-playable'

export async function archiveEntries(bytes: Uint8Array) {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  const entries = await reader.getEntries()
  await reader.close()
  return entries
}

export async function readEntry(bytes: Uint8Array, name: string): Promise<Uint8Array> {
  const entries = await archiveEntries(bytes)
  const entry = entries.find((e) => e.filename === name)
  if (!entry || entry.directory || !entry.getData) throw new Error(`missing entry ${name}`)
  return entry.getData(new Uint8ArrayWriter(), { useWebWorkers: false })
}

export function jsonOf(bytes: Uint8Array): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

/** A minimal but structurally valid PNG: signature + one correct IHDR chunk, padded to `size` bytes if given. */
export function validPng(
  width = 64,
  height = 64,
  tail: readonly number[] = [1, 2, 3, 4],
  size?: number,
): Uint8Array {
  const header = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be32(width), ...be32(height), 0x08, 0x02, 0x00, 0x00, 0x00,
    ...tail,
  ]
  if (size === undefined || size <= header.length) return new Uint8Array(header)
  const padded = new Uint8Array(size)
  padded.set(header)
  return padded
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

export interface AssetOverrides {
  assetId?: string
  mediaType?: PlayableImageAsset['mediaType']
  sha256?: string
  fileName?: string
  width?: number
  height?: number
  bytes?: Uint8Array
}

/** Builds a Playable Asset whose stored metadata is self-consistent unless overridden. */
export async function makeAsset(overrides: AssetOverrides = {}): Promise<PlayableImageAsset> {
  const bytes = overrides.bytes ?? validPng(64, 64, [overrides.assetId?.charCodeAt(0) ?? 9])
  return {
    assetId: overrides.assetId ?? 'asset-1',
    mediaType: overrides.mediaType ?? 'image/png',
    sha256: overrides.sha256 ?? (await sha256Hex(bytes)),
    fileName: overrides.fileName ?? 'card.png',
    width: overrides.width ?? 64,
    height: overrides.height ?? 64,
    bytes,
  }
}

export function makeCard(overrides: Partial<PlayableCardContent> = {}): PlayableCardContent {
  return {
    cardContentId: overrides.cardContentId ?? 'card-1',
    name: overrides.name ?? 'Card',
    imageAssetId: overrides.imageAssetId ?? 'asset-1',
  }
}

export function makeDeck(overrides: Partial<PlayableDeckBuild> = {}): PlayableDeckBuild {
  return {
    formatVersion: 1,
    projectId: overrides.projectId ?? 'project-1',
    projectName: overrides.projectName ?? 'My Deck',
    cards: overrides.cards ?? [],
    deckOrder: overrides.deckOrder ?? [],
    assets: overrides.assets ?? new Map(),
  }
}
