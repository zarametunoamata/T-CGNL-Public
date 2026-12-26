import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  CGNLP_LIMITS,
  createCreatorProject,
  type CreatorProject,
  type CreatorRuntime,
} from '../../src/creator'
import { serializeCgnlp } from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'

const NOW = new Date('2026-09-04T00:00:00.000Z')
const PROJECT_ID = '80000000-0000-4000-8000-000000000001'
const CARD_ID = '80000000-0000-4000-8000-000000000002'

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

function be32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
}

function pngHeader(width: number, height: number): number[] {
  return [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be32(width), ...be32(height), 0x08, 0x02, 0x00, 0x00, 0x00,
  ]
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, '0')).join('')
}

function uuid(n: number): string {
  return `80000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

interface Built {
  project: CreatorProject
  bytesById: Map<string, Uint8Array>
}

/** Registers `count` distinct PNG Assets of `size` bytes each. */
async function projectWithAssets(count: number, size: number): Promise<Built> {
  let state = createCreatorProject({ creatorVersion: '0.5.0' }, runtime(PROJECT_ID))
  const added = applyCreatorOperation(state, { type: 'addCardContent' }, runtime(CARD_ID))
  if (!added.ok) throw new Error('addCardContent failed')
  state = added.state

  const bytesById = new Map<string, Uint8Array>()
  for (let i = 0; i < count; i += 1) {
    const bytes = new Uint8Array(Math.max(size, 24))
    bytes.set(pngHeader(64, 64))
    bytes[bytes.length - 1] = i & 0xff
    bytes[bytes.length - 2] = (i >> 8) & 0xff
    const registered = applyCreatorOperation(
      state,
      {
        type: 'registerAsset',
        fileName: `a${i}.png`,
        mediaType: 'image/png',
        hash: await sha256Hex(bytes),
      },
      runtime(uuid(100 + i)),
    )
    if (!registered.ok) throw new Error(`registerAsset ${i} failed: ${registered.error.code}`)
    state = registered.state
    bytesById.set(uuid(100 + i), bytes)
  }
  return { project: state, bytesById }
}

async function run(built: Built) {
  return serializeCgnlp(built.project, {
    creatorVersion: '0.5.0',
    resolveAssetBytes: (id) => built.bytesById.get(String(id)),
    now: () => NOW,
    requestedProjectName: 'Limits',
  })
}

describe('Stage 2 export — archive limit preflight', () => {
  it('produces a `.cgnlp` at the single-entry size boundary that Stage 3 can import', async () => {
    const built = await projectWithAssets(1, CGNLP_LIMITS.singleExpandedBytes)
    const result = await run(built)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const imported = await importCgnlp(result.bytes)
    expect(imported.ok).toBe(true)
  })

  it('fails when a single entry would expand past the limit', async () => {
    const built = await projectWithAssets(1, CGNLP_LIMITS.singleExpandedBytes + 1)
    const result = await run(built)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ARCHIVE_LIMIT_EXCEEDED')
    expect(result.project).toBe(built.project) // unchanged input reference
  })

  it('fails when the JSON + Asset expanded total would exceed the limit', async () => {
    const per = 13 * 1024 * 1024
    const built = await projectWithAssets(5, per) // 65 MiB of binaries, each < 16 MiB
    const result = await run(built)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ARCHIVE_LIMIT_EXCEEDED')
    expect(result.error.message).toMatch(/expand to \d+ bytes/)
  })

  it('fails when the archive would contain more than the entry-count limit', async () => {
    const built = await projectWithAssets(CGNLP_LIMITS.entries - 4, 32) // + 5 JSON entries = over
    const result = await run(built)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ARCHIVE_LIMIT_EXCEEDED')
    expect(result.error.message).toMatch(/entries/)
  })

  it('still rejects a broken Asset hash before the size preflight', async () => {
    const built = await projectWithAssets(1, 64)
    const result = await serializeCgnlp(built.project, {
      creatorVersion: '0.5.0',
      resolveAssetBytes: () => new Uint8Array([9, 9, 9, 9]),
      now: () => NOW,
      requestedProjectName: 'Limits',
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_HASH_MISMATCH')
  })
})
