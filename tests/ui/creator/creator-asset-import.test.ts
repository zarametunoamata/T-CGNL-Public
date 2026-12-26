import { describe, expect, it } from 'vitest'
import type { CardContentId, CreatorRuntime } from '../../../src/creator'
import { prepareImageAsset, sniffImageMediaType } from '../../../src/ui/creator/assetImport'
import {
  applySessionOperation,
  createCreatorSession,
  registerSessionImageAsset,
} from '../../../src/ui/creator/creatorSession'
import { jpegBytes, pngBytes as validPngBytes } from './imageFixtures'

const PROJECT_ID = '40000000-0000-4000-8000-000000000001'
const CARD_1 = '40000000-0000-4000-8000-000000000002'
const CARD_2 = '40000000-0000-4000-8000-000000000003'
const ASSET_ID = '40000000-0000-4000-8000-000000000004'
const NOW = new Date('2026-09-04T00:00:00.000Z')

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

function pngBytes(tag = 0): Uint8Array {
  return validPngBytes(4, 4, [tag, 9, 9, 9])
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, '0')).join('')
}

const card1 = CARD_1 as CardContentId
const card2 = CARD_2 as CardContentId

function sessionWithCards() {
  let session = createCreatorSession(runtime(PROJECT_ID))
  const a = applySessionOperation(session, { type: 'addCardContent' }, runtime(CARD_1))
  session = a.ok ? a.session : session
  const b = applySessionOperation(session, { type: 'addCardContent' }, runtime(CARD_2))
  return b.ok ? b.session : session
}

describe('prepareImageAsset', () => {
  it('accepts a PNG and reports the real media type, hash, and name', async () => {
    const bytes = pngBytes()
    const result = await prepareImageAsset(new File([bytes.slice().buffer], 'art.png'))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.asset.mediaType).toBe('image/png')
    expect(result.asset.hash).toBe(await sha256Hex(bytes))
    expect(result.asset.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(result.asset.fileName).toBe('art.png')
  })

  it('accepts a JPEG', async () => {
    const result = await prepareImageAsset(new Blob([jpegBytes().slice().buffer]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.asset.mediaType).toBe('image/jpeg')
    expect(result.asset.fileName).toBe('image.jpg')
  })

  it('rejects a non-image blob', async () => {
    const result = await prepareImageAsset(new Blob([new Uint8Array([1, 2, 3, 4])]))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('UNSUPPORTED_IMAGE')
  })

  it('rejects an empty file', async () => {
    const result = await prepareImageAsset(new Blob([]))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('EMPTY_FILE')
  })

  it('sniffs only from the leading bytes', () => {
    expect(sniffImageMediaType(pngBytes())).toBe('image/png')
    expect(sniffImageMediaType(jpegBytes())).toBe('image/jpeg')
    expect(sniffImageMediaType(new Uint8Array([1, 2, 3]))).toBeUndefined()
  })
})

describe('registerSessionImageAsset', () => {
  it('registers metadata, stores a copy of the bytes, and links the Card atomically', async () => {
    const start = sessionWithCards()
    const bytes = pngBytes(1)
    const result = await registerSessionImageAsset(
      start,
      card1,
      new File([bytes.slice().buffer], 'hero.png'),
      runtime(ASSET_ID),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.session.dirty).toBe(true)

    const asset = result.session.project.assets[ASSET_ID]
    expect(asset.mediaType).toBe('image/png')
    expect(asset.hash).toBe(await sha256Hex(bytes))
    expect(result.session.project.cardContents[CARD_1].imageAssetId).toBe(ASSET_ID)

    const stored = result.session.assets.get(ASSET_ID)
    expect(stored && [...stored]).toEqual([...bytes])
  })

  it('isolates the stored bytes from later mutation of the source array', async () => {
    const start = sessionWithCards()
    const source = pngBytes(2)
    const result = await registerSessionImageAsset(
      start,
      card1,
      new File([source.slice().buffer], 'a.png'),
      runtime(ASSET_ID),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    source.fill(0)
    const stored = result.session.assets.get(ASSET_ID)
    expect(stored?.[0]).toBe(0x89)
  })

  it('leaves the session untouched when the target Card does not exist', async () => {
    const start = sessionWithCards()
    const before = JSON.stringify(start.project)
    const result = await registerSessionImageAsset(
      start,
      '40000000-0000-4000-8000-0000000000ff' as CardContentId,
      new File([pngBytes(3).slice().buffer], 'a.png'),
      runtime(ASSET_ID),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('CARD_CONTENT_NOT_FOUND')
    expect(result.session).toBe(start)
    expect(JSON.stringify(start.project)).toBe(before)
    expect(start.assets.size).toBe(0)
  })

  it('rejects an unsupported image without touching the session', async () => {
    const start = sessionWithCards()
    const result = await registerSessionImageAsset(
      start,
      card1,
      new Blob([new Uint8Array([1, 2, 3, 4, 5])]),
      runtime(ASSET_ID),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('UNSUPPORTED_IMAGE')
    expect(start.assets.size).toBe(0)
    expect(start.project.cardContents[CARD_1].imageAssetId).toBeNull()
  })

  it('reuses one Asset for identical bytes registered on a second Card', async () => {
    let session = sessionWithCards()
    const bytes = pngBytes(4)
    const first = await registerSessionImageAsset(
      session,
      card1,
      new File([bytes.slice().buffer], 'x.png'),
      runtime(ASSET_ID),
    )
    expect(first.ok).toBe(true)
    if (!first.ok) return
    session = first.session

    const second = await registerSessionImageAsset(
      session,
      card2,
      new File([bytes.slice().buffer], 'y.png'),
      runtime('40000000-0000-4000-8000-0000000000ee'),
    )
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(Object.keys(second.session.project.assets)).toEqual([ASSET_ID])
    expect(second.session.project.cardContents[CARD_2].imageAssetId).toBe(ASSET_ID)
    expect(second.session.assets.size).toBe(1)
  })
})
