/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor as rtlWaitFor,
  within,
} from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import {
  MAX_CARD_THUMBNAIL_IMAGES,
  cardThumbnailImageCacheGeneration,
  cardThumbnailImageCacheSize,
  cardThumbnailImageKey,
  clearCardThumbnailImageCache,
  getCardThumbnailImage,
  putCardThumbnailImage,
  resolveCardThumbnailImage,
} from '../../../src/ui/creator/cardThumbnailCache'
import { useCommittableSession } from './sessionHarness'
import { pngFile } from './imageFixtures'

const waitFor: typeof rtlWaitFor = (cb, options) => rtlWaitFor(cb, { timeout: 4000, ...options })

const RealBlob = globalThis.Blob
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  // jsdom's Blob has no `.stream()`; the real `.cgnlp` serialiser used by the
  // Library-record fixtures needs it.
  globalThis.Blob = NodeBlob as unknown as typeof Blob
})
afterAll(() => {
  globalThis.Blob = RealBlob
})

afterEach(() => {
  cleanup()
  clearCardThumbnailImageCache()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// --- unit: the cache module ------------------------------------------------

function fakeBitmap(): ImageBitmap {
  return { width: 4, height: 4, close: vi.fn() } as unknown as ImageBitmap
}

describe('cardThumbnailCache — bounded LRU + shared decode', () => {
  it('keys by content hash + media type and round-trips a stored bitmap', () => {
    const key = cardThumbnailImageKey('hash-abc', 'image/png')
    expect(getCardThumbnailImage(key)).toBeUndefined()
    const bmp = fakeBitmap()
    putCardThumbnailImage(key, bmp)
    expect(getCardThumbnailImage(key)).toBe(bmp)
    expect(cardThumbnailImageCacheSize()).toBe(1)
  })

  it('evicts the least-recently-used entry past the bound and closes its bitmap', () => {
    const bitmaps: ImageBitmap[] = []
    for (let i = 0; i < MAX_CARD_THUMBNAIL_IMAGES; i += 1) {
      const b = fakeBitmap()
      bitmaps.push(b)
      putCardThumbnailImage(cardThumbnailImageKey(`h${i}`, 'image/png'), b)
    }
    expect(cardThumbnailImageCacheSize()).toBe(MAX_CARD_THUMBNAIL_IMAGES)

    // Touch key h0 so it is no longer the LRU.
    getCardThumbnailImage(cardThumbnailImageKey('h0', 'image/png'))
    const overflow = fakeBitmap()
    putCardThumbnailImage(cardThumbnailImageKey('h-new', 'image/png'), overflow)

    expect(cardThumbnailImageCacheSize()).toBe(MAX_CARD_THUMBNAIL_IMAGES)
    // h1 was the LRU -> evicted and closed; h0 survived.
    expect(getCardThumbnailImage(cardThumbnailImageKey('h1', 'image/png'))).toBeUndefined()
    expect((bitmaps[1].close as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1)
    expect(getCardThumbnailImage(cardThumbnailImageKey('h0', 'image/png'))).toBe(bitmaps[0])
  })

  it('shares one decode Promise for concurrent callers of the same key; caches only success', async () => {
    const key = cardThumbnailImageKey('shared', 'image/png')
    const produce = vi.fn(async () => fakeBitmap())
    const [a, b] = await Promise.all([
      resolveCardThumbnailImage(key, produce),
      resolveCardThumbnailImage(key, produce),
    ])
    expect(produce).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    // subsequent call is a plain cache hit
    expect(await resolveCardThumbnailImage(key, produce)).toBe(a)
    expect(produce).toHaveBeenCalledTimes(1)

    // a null (failed) decode is not cached — the next call retries.
    const failKey = cardThumbnailImageKey('bad', 'image/png')
    const failing = vi.fn(async () => null)
    expect(await resolveCardThumbnailImage(failKey, failing)).toBeNull()
    expect(await resolveCardThumbnailImage(failKey, failing)).toBeNull()
    expect(failing).toHaveBeenCalledTimes(2)
  })

  it('clear() drops every entry and closes every bitmap', () => {
    const b1 = fakeBitmap()
    const b2 = fakeBitmap()
    putCardThumbnailImage(cardThumbnailImageKey('x', 'image/png'), b1)
    putCardThumbnailImage(cardThumbnailImageKey('y', 'image/png'), b2)
    clearCardThumbnailImageCache()
    expect(cardThumbnailImageCacheSize()).toBe(0)
    expect((b1.close as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1)
    expect((b2.close as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1)
  })
})

describe('cardThumbnailCache — clear vs. in-flight decode (ownership)', () => {
  it('putCardThumbnailImage keeps the incumbent, closes the newcomer, returns the incumbent', () => {
    const key = cardThumbnailImageKey('canon', 'image/png')
    const a = fakeBitmap()
    const b = fakeBitmap()
    expect(putCardThumbnailImage(key, a)).toBe(a)
    // A different bitmap for the same key: newcomer is rejected, not returned.
    const returned = putCardThumbnailImage(key, b)
    expect(returned).toBe(a)
    expect((b.close as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1)
    expect((a.close as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()
    expect(getCardThumbnailImage(key)).toBe(a)
    expect(cardThumbnailImageCacheSize()).toBe(1)
  })

  it('advances the cache generation on clear', () => {
    const g0 = cardThumbnailImageCacheGeneration()
    clearCardThumbnailImageCache()
    expect(cardThumbnailImageCacheGeneration()).toBe(g0 + 1)
  })

  it('Race A — old decode resolves first: old is closed & never re-inserted, new becomes canonical', async () => {
    const key = cardThumbnailImageKey('race-a', 'image/png')
    const gateOld = deferred()
    const gateNew = deferred()
    const oldBmp = fakeBitmap()
    const newBmp = fakeBitmap()

    const pOld = resolveCardThumbnailImage(key, async () => {
      await gateOld.promise
      return oldBmp
    })
    // Project replacement mid-decode.
    clearCardThumbnailImageCache()
    const pNew = resolveCardThumbnailImage(key, async () => {
      await gateNew.promise
      return newBmp
    })

    // Old finishes first.
    gateOld.resolve()
    expect(await pOld).toBeNull()
    expect((oldBmp.close as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1)
    expect(cardThumbnailImageCacheSize()).toBe(0) // old did NOT repopulate the cleared cache

    // Then the new decode finishes.
    gateNew.resolve()
    const got = await pNew
    expect(got).toBe(newBmp)
    expect((newBmp.close as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()
    expect(getCardThumbnailImage(key)).toBe(newBmp)
    expect(cardThumbnailImageCacheSize()).toBe(1)
  })

  it('Race B — new decode resolves first: old completion cannot overwrite or close the new canonical', async () => {
    const key = cardThumbnailImageKey('race-b', 'image/png')
    const gateOld = deferred()
    const oldBmp = fakeBitmap()
    const newBmp = fakeBitmap()

    const pOld = resolveCardThumbnailImage(key, async () => {
      await gateOld.promise
      return oldBmp
    })
    clearCardThumbnailImageCache()
    const pNew = resolveCardThumbnailImage(key, async () => newBmp)

    // New finishes first and takes the key.
    expect(await pNew).toBe(newBmp)
    expect(getCardThumbnailImage(key)).toBe(newBmp)
    expect(cardThumbnailImageCacheSize()).toBe(1)

    // Old completes late: closed, returns null, leaves the cache untouched.
    gateOld.resolve()
    expect(await pOld).toBeNull()
    expect((oldBmp.close as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1)
    expect((newBmp.close as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()
    expect(getCardThumbnailImage(key)).toBe(newBmp)
    expect(cardThumbnailImageCacheSize()).toBe(1)
  })

  it('concurrent same-key callers with no clear both receive the live canonical bitmap', async () => {
    const key = cardThumbnailImageKey('concurrent', 'image/png')
    const first = fakeBitmap()
    const gate = deferred()
    // Two independent produce fns; inFlight sharing collapses them to one decode.
    const pA = resolveCardThumbnailImage(key, async () => {
      await gate.promise
      return first
    })
    const pB = resolveCardThumbnailImage(key, async () => fakeBitmap())
    gate.resolve()
    const [a, b] = await Promise.all([pA, pB])
    expect(a).toBe(first)
    expect(b).toBe(first) // shared decode -> same canonical, no second bitmap created
    expect(getCardThumbnailImage(key)).toBe(first)
    expect(cardThumbnailImageCacheSize()).toBe(1)
  })
})

// --- integration: CardThumbnail through CreatorApp -----------------------

function stubDecode() {
  let seq = 0
  const spy = vi.fn(async () => {
    seq += 1
    return { width: 4, height: 4, close: vi.fn(), __id: seq } as unknown as ImageBitmap
  })
  vi.stubGlobal('createImageBitmap', spy)
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:t'), revokeObjectURL: vi.fn() })
  return spy
}

function Harness() {
  const { session, commitSession } = useCommittableSession()
  return <CreatorApp session={session} commitSession={commitSession} />
}

const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const templatesRegion = () => screen.getByRole('region', { name: 'Templates' })
const toolbar = () => within(cardListRegion()).getByRole('group', { name: 'カード操作' })
const openCardList = () => fireEvent.click(screen.getByRole('button', { name: '編集' }))
const backToList = () => fireEvent.click(screen.getByRole('button', { name: '← カード一覧' }))
const rowThumbs = () =>
  Array.from(
    cardListRegion().querySelectorAll(
      'tbody tr.creator-card-row canvas.creator-card-thumb',
    ),
  ) as HTMLCanvasElement[]
const thumbCache = (i = 0) => rowThumbs()[i]?.getAttribute('data-thumb-image-cache')

async function addCardWithImage(file: File): Promise<void> {
  fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
  fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
  fireEvent.change(screen.getByLabelText('画像'), { target: { files: [file] } })
  await waitFor(() => expect(screen.getByTestId('card-image-name')).toBeTruthy())
  backToList()
}

describe('CardThumbnail — decode cache (Stage 8-4E)', () => {
  it('decodes an image once, then serves a re-mount (Card-editor round trip) from cache', async () => {
    stubDecode()
    render(<Harness />)
    openCardList()
    await addCardWithImage(pngFile('one.png'))

    await waitFor(() => expect(thumbCache()).toBe('miss'))
    expect(rowThumbs()[0].getAttribute('data-image-decoded')).toBe('true')
    expect(cardThumbnailImageCacheSize()).toBe(1)

    // Round trip through the Card editor: the list unmounts and re-mounts.
    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
    backToList()

    await waitFor(() => expect(thumbCache()).toBe('hit'))
    expect(rowThumbs()[0].getAttribute('data-image-decoded')).toBe('true')
  })

  it('serves a second Card that reuses the same image from cache (no second decode)', async () => {
    stubDecode()
    render(<Harness />)
    openCardList()
    await addCardWithImage(pngFile('same.png'))
    await waitFor(() => expect(thumbCache(0)).toBe('miss'))
    expect(cardThumbnailImageCacheSize()).toBe(1)

    await addCardWithImage(pngFile('same.png')) // identical bytes -> identical hash

    // The second row's thumbnail is served straight from the shared cache.
    await waitFor(() => expect(thumbCache(1)).toBe('hit'))
    expect(cardThumbnailImageCacheSize()).toBe(1) // still one distinct image
  })

  it('a count-only change does not re-run the image decode', async () => {
    const decode = stubDecode()
    render(<Harness />)
    openCardList()
    await addCardWithImage(pngFile('c.png'))
    await waitFor(() => expect(thumbCache()).toBe('miss'))
    decode.mockClear() // editor's own preview decode is out of scope

    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: '枚数を増やす' }))
    await waitFor(() =>
      expect(within(cardListRegion()).getByTestId('selected-count').textContent).toBe('2'),
    )

    expect(decode).not.toHaveBeenCalled()
    expect(rowThumbs()[0].getAttribute('data-image-decoded')).toBe('true')
  })

  it('a card-name change updates the drawn text without re-decoding the image', async () => {
    const decode = stubDecode()
    render(<Harness />)
    openCardList()
    await addCardWithImage(pngFile('n.png'))
    await waitFor(() => expect(thumbCache()).toBe('miss'))
    decode.mockClear()

    fireEvent.change(within(cardListRegion()).getByLabelText('カード名 1'), {
      target: { value: 'Renamed' },
    })

    await waitFor(() =>
      expect(rowThumbs()[0].getAttribute('data-plan-text')).toContain('Renamed'),
    )
    expect(decode).not.toHaveBeenCalled()
    expect(rowThumbs()[0].getAttribute('data-image-decoded')).toBe('true')
  })

  it('replacing the image is a cache miss — a new distinct entry is decoded and cached', async () => {
    stubDecode()
    render(<Harness />)
    openCardList()
    await addCardWithImage(pngFile('first.png'))
    await waitFor(() => expect(thumbCache()).toBe('miss'))
    expect(cardThumbnailImageCacheSize()).toBe(1)

    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [pngFile('second.png')] } })
    await waitFor(() => expect(screen.getByTestId('card-image-name').textContent).toBe('second.png'))
    backToList()

    await waitFor(() => expect(cardThumbnailImageCacheSize()).toBe(2)) // new content decoded
    expect(rowThumbs()[0].getAttribute('data-plan-has-image')).toBe('true')
  })

  it('a template geometry change updates the thumbnail plan (renderer, not cache)', async () => {
    stubDecode()
    render(<Harness />)
    openCardList()
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'カードを追加' }))
    expect(rowThumbs()[0].getAttribute('data-plan-width')).toBe('744')

    fireEvent.click(within(templatesRegion()).getAllByRole('button', { name: '編集' })[0])
    const editor = screen.getByRole('region', { name: 'Template editor' })
    fireEvent.change(within(editor).getByLabelText('幅'), { target: { value: '480' } })
    fireEvent.blur(within(editor).getByLabelText('幅'))
    fireEvent.click(within(editor).getByRole('button', { name: 'テンプレートの変更を適用' }))
    backToList()

    expect(rowThumbs()[0].getAttribute('data-plan-width')).toBe('480')
  })
})

// --- async safety --------------------------------------------------------

interface Deferred {
  readonly promise: Promise<void>
  resolve(): void
}
function deferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('CardThumbnail — decode async safety (Stage 8-4E)', () => {
  it('a slow stale decode does not overwrite the current thumbnail', async () => {
    let call = 0
    const gate = deferred()
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        call += 1
        if (call === 1) await gate.promise // hold the FIRST decode
        return { width: 4, height: 4, close: vi.fn(), __call: call } as unknown as ImageBitmap
      }),
    )
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:t'), revokeObjectURL: vi.fn() })

    render(<Harness />)
    openCardList()
    await addCardWithImage(pngFile('old.png')) // decode #1 starts, blocked at the gate

    // Swap the image while #1 is still in flight — decode #2 runs to completion.
    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [pngFile('new.png')] } })
    await waitFor(() => expect(screen.getByTestId('card-image-name').textContent).toBe('new.png'))
    backToList()
    await waitFor(() => expect(thumbCache()).toBe('miss')) // #2 adopted

    // #1 finally resolves — its effect was cancelled, so it must not touch state.
    gate.resolve()
    await new Promise((r) => setTimeout(r, 20))
    expect(thumbCache()).toBe('miss')
    expect(rowThumbs()[0].getAttribute('data-image-decoded')).toBe('true')
  })

  it('unmounting while a decode is pending leaves no error or state write', async () => {
    const gate = deferred()
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        await gate.promise
        return { width: 4, height: 4, close: vi.fn() } as unknown as ImageBitmap
      }),
    )
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:t'), revokeObjectURL: vi.fn() })
    const errors: unknown[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a))

    const { unmount } = render(<Harness />)
    openCardList()
    await addCardWithImage(pngFile('u.png'))

    unmount()
    gate.resolve()
    await new Promise((r) => setTimeout(r, 20))

    expect(errors.filter((e) => String(e).includes('unmounted'))).toHaveLength(0)
    spy.mockRestore()
  })
})

// --- project replacement clears the shared cache -----------------------

import App from '../../../src/App'
import { createFakeDeckLibrary, makeLibraryRecord } from './fakeDeckLibrary'
import {
  applySessionOperation,
  createCreatorSession,
  registerSessionImageAsset,
  confirmSessionProjectName,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { serializeCgnlp } from '../../../src/creator-export'
import type { CardContentId } from '../../../src/creator'

describe('CardThumbnail cache — cleared on Project replacement', () => {
  it('opening a different Library deck drops the previous deck\'s cached images', async () => {
    stubDecode()
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    render(<App deckLibraryRepository={repo} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    await waitFor(() =>
      expect(
        screen.getByRole('region', { name: 'Deck list' }).querySelector('.creator-library-rows'),
      ).toBeTruthy(),
    )

    // Open A, give a card an image so the cache is populated.
    const rowA = within(screen.getByRole('region', { name: 'Deck list' }))
      .getByText('Deck A')
      .closest('li') as HTMLElement
    fireEvent.click(within(rowA).getByRole('button', { name: '編集' }))
    // Fresh Creator: no workspace to lose, so opening A does not prompt.
    await waitFor(() => expect(screen.getByRole('region', { name: 'Card list' })).toBeTruthy())
    // Select A's seeded card, then open its editor to attach an image.
    fireEvent.click(
      within(cardListRegion()).getByLabelText(/^カード名 1$/).closest('tr') as HTMLElement,
    )
    fireEvent.click(within(toolbar()).getByRole('button', { name: '編集' }))
    fireEvent.change(screen.getByLabelText('画像'), { target: { files: [pngFile('a.png')] } })
    await waitFor(() => expect(screen.getByTestId('card-image-name')).toBeTruthy())
    backToList()
    await waitFor(() => expect(cardThumbnailImageCacheSize()).toBeGreaterThan(0))

    // Open B — the Project id changes, so the shared cache is cleared.
    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    const rowB = within(screen.getByRole('region', { name: 'Deck list' }))
      .getByText('Deck B')
      .closest('li') as HTMLElement
    fireEvent.click(within(rowB).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Card list' })).toBeTruthy())

    // B's card has no image, so nothing repopulates it.
    await waitFor(() => expect(cardThumbnailImageCacheSize()).toBe(0))
  }, 20000)
})

// --- Stage 9C-10: new Project's own decode must survive the clear ------

import { asDeckLibraryId, type DeckLibraryRecord } from '../../../src/creator-library'

let imageRecordSeq = 0

/**
 * A real, image-bearing Library record — genuinely serialized through
 * `serializeCgnlp` (the same path `saveSessionToLibrary` / "保存" uses), not a
 * synthetic seed. Needed because {@link makeLibraryRecord} (used by the
 * `describe` above) never attaches an image, so it cannot reproduce the
 * Stage 9C-10 race: that race only fires when a freshly-mounted
 * `CardThumbnail` already has a real `imageAssetId`/hash to decode the moment
 * it mounts, which only a pre-existing image in the record's own `.cgnlp`
 * bytes can set up.
 */
async function makeImageLibraryRecord(name: string, imageFile: File): Promise<DeckLibraryRecord> {
  const batch = imageRecordSeq++
  let seq = 0
  const runtime = {
    createUuid: () =>
      `9c100000-0000-4000-8000-${(batch * 1000 + seq++).toString(16).padStart(12, '0')}`,
    now: () => new Date('2026-09-21T00:00:00.000Z'),
  }
  let session = createCreatorSession(runtime)
  const added = applySessionOperation(session, { type: 'addCardContent' }, runtime)
  if (!added.ok) throw new Error('makeImageLibraryRecord: addCardContent failed')
  session = added.session
  const cardContentId = Object.keys(session.project.cardContents)[0] as CardContentId

  const imaged = await registerSessionImageAsset(session, cardContentId, imageFile, runtime)
  if (!imaged.ok) {
    throw new Error(`makeImageLibraryRecord: registerSessionImageAsset failed (${imaged.error.code})`)
  }
  session = imaged.session as CreatorSession

  const named = confirmSessionProjectName(session, name)
  session = named.ok ? named.session : session

  const serialized = await serializeCgnlp(session.project, {
    creatorVersion: '0.4.0',
    resolveAssetBytes: session.assets.toResolver(),
    requestedProjectName: name,
    now: () => new Date('2026-09-21T00:00:00.000Z'),
  })
  if (!serialized.ok) throw new Error(`makeImageLibraryRecord: serialize failed (${serialized.error.code})`)

  return {
    libraryId: asDeckLibraryId(`9c101eeb-0000-4000-8000-${batch.toString(16).padStart(12, '0')}`),
    projectId: serialized.project.projectId,
    projectName: serialized.project.projectName ?? name,
    cgnlpBytes: serialized.bytes,
    createdAt: '2026-09-21T00:00:00.000Z',
    updatedAt: '2026-09-21T00:00:00.000Z',
    tags: [],
  }
}

describe('CardThumbnail — new Project decode survives the clear (Stage 9C-10)', () => {
  it('Library reload/open: opening a second image-bearing deck decodes its OWN thumbnail (not shot down by the replacement cache clear)', async () => {
    stubDecode()
    const repo = createFakeDeckLibrary()
    repo.seed(await makeImageLibraryRecord('Deck A', pngFile('a-9c10.png')))
    repo.seed(await makeImageLibraryRecord('Deck B', pngFile('b-9c10.png')))
    render(<App deckLibraryRepository={repo} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    await waitFor(() =>
      expect(
        screen.getByRole('region', { name: 'Deck list' }).querySelector('.creator-library-rows'),
      ).toBeTruthy(),
    )

    // Open A — a real Library load (Project replacement #1): its own image
    // decodes and populates the shared cache for the first time.
    const rowA = within(screen.getByRole('region', { name: 'Deck list' }))
      .getByText('Deck A')
      .closest('li') as HTMLElement
    fireEvent.click(within(rowA).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Card list' })).toBeTruthy())
    await waitFor(() => expect(rowThumbs()[0]?.getAttribute('data-image-decoded')).toBe('true'))

    // Switch to B — Project replacement #2. B's own first decode must survive
    // the clear this replacement triggers; before the Stage 9C-10 fix, a child
    // CardThumbnail effect could capture the pre-clear cache generation before
    // CreatorApp's own (then post-render) effect bumped it, so B's genuinely
    // fresh decode was discarded as "stale" and the thumbnail stayed blank.
    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    const rowB = within(screen.getByRole('region', { name: 'Deck list' }))
      .getByText('Deck B')
      .closest('li') as HTMLElement
    fireEvent.click(within(rowB).getByRole('button', { name: '編集' }))
    // A was loaded fresh from the Library and never edited afterward, so it is
    // clean/registered — the "unsaved work" prompt is skipped entirely (matches
    // `shouldPromptForReplacement`'s own "nothing to lose" bypass); handle
    // either outcome rather than assuming a dialog always appears.
    await waitFor(() => {
      const dialog = screen.queryByRole('dialog')
      const cardList = screen.queryByRole('region', { name: 'Card list' })
      expect(dialog !== null || cardList !== null).toBe(true)
    })
    if (screen.queryByRole('dialog')) {
      fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
    }
    await waitFor(() => expect(screen.getByRole('region', { name: 'Card list' })).toBeTruthy())

    await waitFor(() => expect(rowThumbs()[0]?.getAttribute('data-image-decoded')).toBe('true'))
    expect(rowThumbs()[0]?.getAttribute('data-thumb-image-cache')).toBe('miss')
  }, 20000)

  it('.cgnlp Import: loading a second image-bearing file decodes its OWN thumbnail (not shot down by the replacement cache clear)', async () => {
    stubDecode()
    const repo = createFakeDeckLibrary()
    repo.seed(await makeImageLibraryRecord('Deck A', pngFile('a2-9c10.png')))
    render(<App deckLibraryRepository={repo} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    await waitFor(() =>
      expect(
        screen.getByRole('region', { name: 'Deck list' }).querySelector('.creator-library-rows'),
      ).toBeTruthy(),
    )
    const rowA = within(screen.getByRole('region', { name: 'Deck list' }))
      .getByText('Deck A')
      .closest('li') as HTMLElement
    fireEvent.click(within(rowA).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Card list' })).toBeTruthy())
    await waitFor(() => expect(rowThumbs()[0]?.getAttribute('data-image-decoded')).toBe('true'))

    // A real, distinct image-bearing .cgnlp — genuinely parsed by the real
    // `importSession` (this render never overrides `runImport`), exercising the
    // actual file-load replacement path end to end.
    const importRecord = await makeImageLibraryRecord('Imported Deck', pngFile('c2-9c10.png'))
    const importFile = new File(
      [importRecord.cgnlpBytes.slice().buffer as ArrayBuffer],
      'imported.cgnlp',
      { type: 'application/octet-stream' },
    )
    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    const input = within(screen.getByRole('region', { name: 'Deck list' })).getByLabelText(
      '編集用ファイルを読み込む',
    )
    fireEvent.change(input, { target: { files: [importFile] } })
    await waitFor(() => {
      const dialog = screen.queryByRole('dialog')
      const cardList = screen.queryByRole('region', { name: 'Card list' })
      expect(dialog !== null || cardList !== null).toBe(true)
    })
    if (screen.queryByRole('dialog')) {
      fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
    }
    await waitFor(() => expect(screen.getByRole('region', { name: 'Card list' })).toBeTruthy())

    await waitFor(() => expect(rowThumbs()[0]?.getAttribute('data-image-decoded')).toBe('true'))
  }, 20000)
})
