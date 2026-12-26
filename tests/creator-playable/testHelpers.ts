import { expect, vi } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  type CreatorOperation,
  type CreatorOperationResult,
  type CreatorOperationSuccess,
  type CreatorProject,
  type CreatorRuntime,
  type NewCreatorTemplate,
} from '../../src/creator'
import { freezeCreatorProject } from '../../src/creator/model'
import { createCreatorAssetStore, type CreatorAssetStore } from '../../src/ui/creator/assetStore'
import type { PlayableCardRuntime } from '../../src/creator-playable'

export const NOW = new Date('2026-09-05T00:00:00.000Z')

export function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('Test UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

export function expectSuccess(result: CreatorOperationResult): CreatorOperationSuccess {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result
}

export function applySuccess(
  state: CreatorProject,
  operation: CreatorOperation,
  ...ids: string[]
): CreatorProject {
  return expectSuccess(applyCreatorOperation(state, operation, ids.length ? runtime(...ids) : {}))
    .state
}

export function newProject(projectId: string): CreatorProject {
  return createCreatorProject({ creatorVersion: '0.5.5' }, runtime(projectId))
}

const DEFAULT_TEXT_STYLE = {
  fontSize: 20,
  minFontSize: 10,
  fontFamily: 'sans-serif',
  fontWeight: 400,
  color: '#000000',
  horizontalAlign: 'left' as const,
  verticalAlign: 'top' as const,
  wrap: true,
  autoShrink: true,
}

export function template(fieldName = 'Cost'): NewCreatorTemplate {
  return {
    name: 'Standard',
    canvas: { width: 400, height: 500, backgroundColor: '#ffffff' },
    imageSlot: { bounds: { x: 10, y: 10, width: 300, height: 200 }, fit: 'cover' },
    nameField: { bounds: { x: 10, y: 220, width: 300, height: 40 }, style: DEFAULT_TEXT_STYLE },
    textFields: [
      { name: fieldName, bounds: { x: 10, y: 270, width: 300, height: 30 }, style: DEFAULT_TEXT_STYLE },
    ],
  }
}

/** Rewrites one CardContent in place, bypassing operations (used for customLayout, which has no Stage 1 operation). */
export function withCard(
  project: CreatorProject,
  cardContentId: string,
  patch: Partial<CreatorProject['cardContents'][string]>,
): CreatorProject {
  return freezeCreatorProject({
    ...project,
    cardContents: {
      ...project.cardContents,
      [cardContentId]: { ...project.cardContents[cardContentId], ...patch },
    },
  })
}

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

/** A minimal but structurally valid PNG: signature + one correct IHDR chunk. */
export function validPng(width = 64, height = 64, tail: readonly number[] = [1, 2, 3, 4]): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be32(width), ...be32(height), 0x08, 0x02, 0x00, 0x00, 0x00,
    ...tail,
  ])
}

export function fakeBitmap(): ImageBitmap {
  return { width: 10, height: 10, close: vi.fn() } as unknown as ImageBitmap
}

export function assetStoreWith(entries: Iterable<readonly [string, Uint8Array]>): CreatorAssetStore {
  return createCreatorAssetStore(entries)
}

/** A working runtime whose render/decode/hash/id steps are all fully injectable fakes. */
export function fakeRuntime(overrides: Partial<PlayableCardRuntime> = {}): PlayableCardRuntime {
  let nextAssetId = 0
  return {
    decodeImage: vi.fn(async () => fakeBitmap()),
    renderCard: vi.fn(async () => ({
      ok: true as const,
      blob: new Blob([validPng().slice().buffer as ArrayBuffer], { type: 'image/png' }),
    })),
    sha256: vi.fn(async (bytes: Uint8Array) => `hash-${bytes.length}-${bytes[bytes.length - 1] ?? 0}`),
    createAssetId: vi.fn(() => `playable-asset-${nextAssetId++}`),
    ...overrides,
  }
}
