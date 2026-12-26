import { describe, expect, it, vi } from 'vitest'
import {
  CREATOR_MAX_LONG_EDGE,
  CREATOR_MAX_SHORT_EDGE,
  MAX_ASSET_BYTES,
  MAX_SESSION_ASSET_BYTES,
  type CardContentId,
  type CreatorRuntime,
} from '../../../src/creator'
import { prepareImageAsset } from '../../../src/ui/creator/assetImport'
import {
  applySessionOperation,
  createCreatorSession,
  registerSessionImageAsset,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { pngBytes } from './imageFixtures'

const PROJECT_ID = '90000000-0000-4000-8000-000000000001'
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

function cardId(n: number): CardContentId {
  return `90000000-0000-4000-8000-${String(n + 100).padStart(12, '0')}` as CardContentId
}

function sessionWithCards(count: number): CreatorSession {
  let session = createCreatorSession(runtime(PROJECT_ID))
  for (let i = 0; i < count; i += 1) {
    const result = applySessionOperation(session, { type: 'addCardContent' }, runtime(cardId(1 + i)))
    session = result.ok ? result.session : session
  }
  return session
}

/** A PNG File of exactly `size` bytes with a valid 64x64 header. */
function pngFileOfSize(size: number, name: string, marker = 0): File {
  const bytes = new Uint8Array(Math.max(size, 24))
  bytes.set(pngBytes(64, 64, []))
  bytes[bytes.length - 1] = marker & 0xff
  return new File([bytes.slice().buffer as ArrayBuffer], name, { type: 'image/png' })
}

describe('prepareImageAsset — dimension gate', () => {
  it('accepts a landscape and a portrait image within the limits', async () => {
    for (const [w, h] of [
      [CREATOR_MAX_LONG_EDGE, CREATOR_MAX_SHORT_EDGE],
      [CREATOR_MAX_SHORT_EDGE, CREATOR_MAX_LONG_EDGE],
    ] as const) {
      const result = await prepareImageAsset(new Blob([pngBytes(w, h).slice().buffer as ArrayBuffer]))
      expect(result.ok).toBe(true)
    }
  })

  it('rejects an image over the long-edge limit', async () => {
    const result = await prepareImageAsset(
      new Blob([pngBytes(CREATOR_MAX_LONG_EDGE + 1, 400).slice().buffer as ArrayBuffer]),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('IMAGE_DIMENSIONS_EXCEEDED')
  })

  it('rejects an image over the short-edge limit', async () => {
    const result = await prepareImageAsset(
      new Blob([pngBytes(2000, CREATOR_MAX_SHORT_EDGE + 1).slice().buffer as ArrayBuffer]),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('IMAGE_DIMENSIONS_EXCEEDED')
  })

  it('rejects a valid signature with an unreadable header', async () => {
    const broken = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ])
    const result = await prepareImageAsset(new Blob([broken.slice().buffer as ArrayBuffer]))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('MALFORMED_IMAGE_HEADER')
  })
})

describe('registerSessionImageAsset — byte-size limits', () => {
  it('accepts an Asset at exactly the single-Asset byte limit', async () => {
    const session = sessionWithCards(1)
    const result = await registerSessionImageAsset(
      session,
      cardId(1),
      pngFileOfSize(MAX_ASSET_BYTES, 'exact.png'),
      runtime('90000000-0000-4000-8000-0000000000a1'),
    )
    if (!result.ok) throw new Error(`register failed: ${result.error.code}: ${result.error.message}`)
    expect(result.session.assets.totalBytes).toBe(MAX_ASSET_BYTES)
  })

  it('rejects an Asset one byte over the limit without reading its bytes', async () => {
    const session = sessionWithCards(1)
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
    const fakeFile = { size: MAX_ASSET_BYTES + 1, arrayBuffer } as unknown as Blob

    const result = await registerSessionImageAsset(
      session,
      cardId(1),
      fakeFile,
      runtime('90000000-0000-4000-8000-0000000000a2'),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_TOO_LARGE')
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(result.session).toBe(session)
    expect(session.assets.size).toBe(0)
  })

  it('rejects a registration that would push the session Asset total over the limit', async () => {
    const per = 13 * 1024 * 1024
    let session = sessionWithCards(6)
    for (let i = 0; i < 4; i += 1) {
      const result = await registerSessionImageAsset(
        session,
        cardId(1 + i),
        pngFileOfSize(per, `a${i}.png`, i + 1),
        runtime(`90000000-0000-4000-8000-${String(200 + i).padStart(12, '0')}`),
      )
      expect(result.ok).toBe(true)
      if (result.ok) session = result.session
    }
    expect(session.assets.totalBytes).toBeLessThanOrEqual(MAX_SESSION_ASSET_BYTES)

    const overflow = await registerSessionImageAsset(
      session,
      cardId(5),
      pngFileOfSize(per, 'a4.png', 99),
      runtime('90000000-0000-4000-8000-0000000002ff'),
    )
    expect(overflow.ok).toBe(false)
    if (overflow.ok) return
    expect(overflow.error.code).toBe('SESSION_ASSETS_TOO_LARGE')
    expect(overflow.session).toBe(session)
  })
})
