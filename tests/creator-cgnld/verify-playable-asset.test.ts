import { describe, expect, it, vi } from 'vitest'
import { CREATOR_MAX_LONG_EDGE, CREATOR_MAX_SHORT_EDGE } from '../../src/creator'
import { verifyPlayableAsset } from '../../src/creator-cgnld'
import { makeAsset, sha256Hex, validPng } from './testHelpers'

const realSha256 = sha256Hex

describe('verifyPlayableAsset', () => {
  it('accepts a well-formed Asset and returns the verified snapshot', async () => {
    const asset = await makeAsset()
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.result.sha256).toBe(asset.sha256)
    expect(result.result.width).toBe(64)
    expect(result.result.height).toBe(64)
  })

  it('Case E — a stored hash that does not match the actual bytes fails with ASSET_HASH_MISMATCH', async () => {
    const asset = await makeAsset({ sha256: 'f'.repeat(64) })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_HASH_MISMATCH')
  })

  it('Case F — a non-PNG mediaType fails with ASSET_MIME_MISMATCH', async () => {
    const asset = await makeAsset({ mediaType: 'image/jpeg' as never })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_MIME_MISMATCH')
  })

  it('Case G — an invalid PNG signature fails with ASSET_PNG_INVALID', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    const asset = await makeAsset({ bytes, sha256: await realSha256(bytes) })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_PNG_INVALID')
  })

  it('Case H — stored dimensions that disagree with the actual PNG fail with ASSET_DIMENSIONS_MISMATCH', async () => {
    const bytes = validPng(64, 64)
    const asset = await makeAsset({ bytes, width: 32, height: 32, sha256: await realSha256(bytes) })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_DIMENSIONS_MISMATCH')
  })

  it('Case I — actual dimensions over the Main/Creator limit fail with ASSET_DIMENSIONS_EXCEEDED', async () => {
    const bytes = validPng(CREATOR_MAX_LONG_EDGE + 1, 500)
    const asset = await makeAsset({ bytes, width: CREATOR_MAX_LONG_EDGE + 1, height: 500, sha256: await realSha256(bytes) })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_DIMENSIONS_EXCEEDED')
  })

  it('accepts dimensions at the exact long/short edge limit', async () => {
    const bytes = validPng(CREATOR_MAX_LONG_EDGE, CREATOR_MAX_SHORT_EDGE)
    const asset = await makeAsset({
      bytes,
      width: CREATOR_MAX_LONG_EDGE,
      height: CREATOR_MAX_SHORT_EDGE,
      sha256: await realSha256(bytes),
    })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(true)
  })

  it('Case J — exactly 16 MiB is accepted', async () => {
    const SIZE = 16 * 1024 * 1024
    const bytes = validPng(64, 64, [1, 2, 3, 4], SIZE)
    const asset = await makeAsset({ bytes, sha256: await realSha256(bytes) })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(true)
  })

  it('Case K — 16 MiB + 1 byte fails with ASSET_TOO_LARGE', async () => {
    const SIZE = 16 * 1024 * 1024 + 1
    const bytes = validPng(64, 64, [1, 2, 3, 4], SIZE)
    const asset = await makeAsset({ bytes, sha256: await realSha256(bytes) })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_TOO_LARGE')
  })

  it('Case L — bytes mutated before verification produce a hash mismatch, not a silent pass', async () => {
    const bytes = validPng(64, 64, [1, 2, 3, 4])
    const correctHash = await realSha256(bytes)
    // Simulate a runtime mutation of the Playable Asset bytes after Stage 5.5 build.
    const mutable = bytes.slice()
    mutable[mutable.length - 1] = 0xff
    const asset = await makeAsset({ bytes: mutable, sha256: correctHash })
    const result = await verifyPlayableAsset(asset, realSha256)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_HASH_MISMATCH')
  })

  it('Case M — TOCTOU: mutating the original array after verification starts does not change what was hashed/returned', async () => {
    const bytes = validPng(64, 64, [7, 7, 7, 7])
    const asset = await makeAsset({ bytes, sha256: await realSha256(bytes) })
    const beforeSnapshot = bytes.slice()

    const sha256Spy = vi.fn(async (snapshot: Uint8Array) => {
      // Mutate the *original* asset.bytes mid-verification, after the snapshot
      // was already taken — this must not affect the snapshot being hashed.
      bytes.fill(0)
      return realSha256(snapshot)
    })

    const result = await verifyPlayableAsset(asset, sha256Spy)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // The returned bytes are the pristine snapshot, unaffected by the later mutation.
    expect([...result.result.bytes]).toEqual([...beforeSnapshot])
    expect(result.result.sha256).toBe(asset.sha256)
  })

  it('a sha256 runtime failure surfaces as SERIALIZE_FAILED', async () => {
    const asset = await makeAsset()
    const result = await verifyPlayableAsset(asset, async () => {
      throw new Error('no crypto')
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('SERIALIZE_FAILED')
  })
})
