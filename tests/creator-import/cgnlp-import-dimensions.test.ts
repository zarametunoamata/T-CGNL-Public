import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  CREATOR_MAX_LONG_EDGE,
  type CreatorProject,
  type CreatorRuntime,
} from '../../src/creator'
import { freezeCreatorProject } from '../../src/creator/model'
import { serializeCgnlp } from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'

const NOW = new Date('2026-09-04T00:00:00.000Z')
const PROJECT_ID = '70000000-0000-4000-8000-000000000001'
const CARD_ID = '70000000-0000-4000-8000-000000000002'
const ASSET_ID = '70000000-0000-4000-8000-000000000003'

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function png(width: number, height: number, tail: readonly number[] = [7, 7, 7, 7]): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be32(width), ...be32(height), 0x08, 0x02, 0x00, 0x00, 0x00,
    ...tail,
  ])
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, '0')).join('')
}

async function projectWithAsset(assetBytes: Uint8Array): Promise<CreatorProject> {
  let state = createCreatorProject({ creatorVersion: '0.5.0' }, runtime(PROJECT_ID))
  const added = applyCreatorOperation(state, { type: 'addCardContent' }, runtime(CARD_ID))
  if (!added.ok) throw new Error('addCardContent failed')
  state = added.state
  const registered = applyCreatorOperation(
    state,
    {
      type: 'registerAsset',
      fileName: 'front.png',
      mediaType: 'image/png',
      hash: await sha256Hex(assetBytes),
    },
    runtime(ASSET_ID),
  )
  if (!registered.ok) throw new Error('registerAsset failed')
  state = registered.state
  return freezeCreatorProject({
    ...state,
    cardContents: {
      ...state.cardContents,
      [CARD_ID]: { ...state.cardContents[CARD_ID], imageAssetId: state.assets[ASSET_ID].assetId },
    },
  })
}

async function buildArchive(assetBytes: Uint8Array): Promise<Uint8Array> {
  const project = await projectWithAsset(assetBytes)
  const result = await serializeCgnlp(project, {
    creatorVersion: '0.5.0',
    resolveAssetBytes: () => assetBytes,
    now: () => NOW,
    requestedProjectName: 'Dim Test',
  })
  if (!result.ok) throw new Error(`export failed: ${result.error.code}`)
  return result.bytes
}

/** Swaps the single asset binary in an already-built `.cgnlp` for `nextBytes`. */
async function swapAssetBinary(archive: Uint8Array, nextBytes: Uint8Array): Promise<Uint8Array> {
  const reader = new ZipReader(new Uint8ArrayReader(archive), { useWebWorkers: false })
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  for (const entry of await reader.getEntries()) {
    if (entry.directory || !entry.getData) continue
    const bytes = entry.filename.startsWith('assets/')
      ? nextBytes
      : await entry.getData(new Uint8ArrayWriter(), { useWebWorkers: false })
    await writer.add(entry.filename, new Uint8ArrayReader(bytes), {
      useWebWorkers: false,
      level: 0,
    })
  }
  await reader.close()
  return writer.close()
}

describe('Stage 3 Creator import — image dimension gate', () => {
  it('imports an Asset within the dimension limits', async () => {
    const bytes = png(1200, 900)
    const result = await importCgnlp(await buildArchive(bytes))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.assets.get(result.project.assets[ASSET_ID].assetId)).toEqual(bytes)
  })

  it('rejects an oversized Asset before it can reach a decode path', async () => {
    const oversized = png(CREATOR_MAX_LONG_EDGE + 200, 900)
    const base = await buildArchive(png(64, 64))
    const tampered = await swapAssetBinary(base, oversized)
    // The tampered binary no longer matches assets.json, but the dimension gate
    // runs first, so that is the reported cause.
    const result = await importCgnlp(tampered)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_DIMENSIONS_EXCEEDED')
  })

  it('rejects an Asset whose image header cannot be parsed', async () => {
    const brokenHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ])
    const base = await buildArchive(png(64, 64))
    const tampered = await swapAssetBinary(base, brokenHeader)
    const result = await importCgnlp(tampered)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('MALFORMED_IMAGE_HEADER')
  })
})
