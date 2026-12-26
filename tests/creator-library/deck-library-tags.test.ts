import { describe, expect, it } from 'vitest'
import { normalizeDeckLibraryTags } from '../../src/creator-library'

describe('normalizeDeckLibraryTags', () => {
  it('trims surrounding whitespace', () => {
    expect(normalizeDeckLibraryTags(['  aggro  ', '\tcontrol\n'])).toEqual(['aggro', 'control'])
  })

  it('drops empty and whitespace-only tags', () => {
    expect(normalizeDeckLibraryTags(['', '   ', 'keep'])).toEqual(['keep'])
  })

  it('removes duplicates, keeping first-seen order', () => {
    expect(normalizeDeckLibraryTags(['b', 'a', 'b', ' a ', 'c'])).toEqual(['b', 'a', 'c'])
  })

  it('returns an empty array for no usable tags', () => {
    expect(normalizeDeckLibraryTags([])).toEqual([])
    expect(normalizeDeckLibraryTags(['  ', ''])).toEqual([])
  })
})
