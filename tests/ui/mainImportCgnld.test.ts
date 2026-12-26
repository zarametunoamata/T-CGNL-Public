import { describe, expect, it } from 'vitest'
import type { CgnldImportWarningCode } from '../../src/import'
import { describeCgnldImportWarning, prepareMainImport } from '../../src/ui/mainImportCgnld'

/**
 * Stage 7 — the Play Import boundary helpers: `prepareMainImport()` reports a
 * hard failure without a candidate, and `describeCgnldImportWarning()` maps
 * every current warning code to plain wording and falls back for any unknown
 * (future) code without throwing.
 */

const KNOWN_CODES: readonly CgnldImportWarningCode[] = [
  'ASSET_HASH_MISMATCH',
  'ASSET_MIME_MISMATCH',
  'ASSET_UNSUPPORTED_IMAGE_FORMAT',
  'ASSET_DECODE_FAILED',
  'ASSET_DIMENSIONS_EXCEEDED',
]

describe('describeCgnldImportWarning', () => {
  it('maps every current warning code to non-empty JP wording that names the outcome', () => {
    for (const code of KNOWN_CODES) {
      const text = describeCgnldImportWarning(code)
      expect(text.length).toBeGreaterThan(0)
      expect(text).toContain('使用されません')
    }
  })

  it('distinct wording per known code', () => {
    const seen = new Set(KNOWN_CODES.map((c) => describeCgnldImportWarning(c)))
    expect(seen.size).toBe(KNOWN_CODES.length)
  })

  it('falls back to a generic sentence for an unknown / future code, never throwing', () => {
    expect(() => describeCgnldImportWarning('ASSET_SOMETHING_NEW')).not.toThrow()
    const generic = describeCgnldImportWarning('ASSET_SOMETHING_NEW')
    expect(generic).toContain('使用されません')
    expect(generic).not.toBe(describeCgnldImportWarning('ASSET_HASH_MISMATCH'))
  })
})

describe('prepareMainImport — hard failure', () => {
  it('a non-archive Blob fails before any candidate exists (no commit handle)', async () => {
    const result = await prepareMainImport(
      new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'application/octet-stream' }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_ARCHIVE')
    expect(result).not.toHaveProperty('commit')
  })
})
