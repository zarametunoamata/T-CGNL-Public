/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { readFileSync } from 'node:fs'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor as rtlWaitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { buildPlayableDeck } from '../../../src/creator-playable'
import { serializePlayableDeck } from '../../../src/creator-cgnld'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../../src/import'
import { importCgnldIntoFreshTable, prepareMainImport } from '../../../src/ui/mainImportCgnld'
import { serializeCgnlp } from '../../../src/creator-export'
import {
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  setSessionCardName,
  setSessionDeckEntryCount,
} from '../../../src/ui/creator/creatorSession'
import { asDeckLibraryId, type DeckLibraryRecord } from '../../../src/creator-library'
import { buildCgnldBytesFromRecord } from '../../../src/ui/creator/creatorLibrary'
import { createFakeDeckLibrary, type FakeDeckLibrary } from './fakeDeckLibrary'

// Real `.cgnlp`/`.cgnld` serialisation runs through these flows; keep async
// settles generous under a loaded suite.
const waitFor: typeof rtlWaitFor = (cb, options) => rtlWaitFor(cb, { timeout: 8000, ...options })

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// --- jsdom-safe pieces of the real pipeline (mirrors stage7-main-import) --------

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x08, 0x08, 0x02, 0x00, 0x00, 0x00, 1, 2, 3, 4,
])

let assetSeq = 0
function fakeBuildPlayableDeck(
  ...[project, assets]: Parameters<typeof buildPlayableDeck>
): ReturnType<typeof buildPlayableDeck> {
  return buildPlayableDeck(project, assets, {
    renderCard: async () => ({
      ok: true,
      blob: new Blob([TINY_PNG.slice().buffer as ArrayBuffer], { type: 'image/png' }),
    }),
    createAssetId: () => `play-in-main-asset-${(assetSeq += 1)}`,
  })
}

const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const dimensions = readCgnldImageDimensions(bytes, mimeType)
  if (!dimensions) throw new Error('fixture cannot decode')
  return dimensions
}
const jsdomSafeImportCgnld = (file: Blob) =>
  importCgnldIntoFreshTable(file, { decodeImage: headerDecoder })
/** Play-side file-picker prepare (jsdom-safe): reads PNG headers, no `createImageBitmap`. */
const jsdomSafePrepare = (file: Blob) =>
  prepareMainImport(file, { decodeImage: headerDecoder })

async function withNodeBlob<T>(run: () => Promise<T>): Promise<T> {
  const jsdomBlob = globalThis.Blob
  globalThis.Blob = NodeBlob as unknown as typeof Blob
  try {
    return await run()
  } finally {
    globalThis.Blob = jsdomBlob
  }
}

// --- library record fixtures --------------------------------------------------

let recordSeq = 0
async function makePlayableRecord(
  name: string,
  deckCount: number,
  opts: { readonly blankCardName?: boolean } = {},
): Promise<DeckLibraryRecord> {
  const batch = recordSeq++
  let seq = 0
  const runtime = {
    createUuid: () => `d4d40000-0000-4000-8000-${(batch * 1000 + seq++).toString(16).padStart(12, '0')}`,
    now: () => new Date('2026-09-07T00:00:00.000Z'),
  }
  let session = createCreatorSession(runtime)
  const added = applySessionOperation(session, { type: 'addCardContent' }, runtime)
  session = added.ok ? added.session : session
  const cardId = session.project.cardOrder[0]
  if (!opts.blankCardName) {
    const namedCard = setSessionCardName(session, cardId, `${name} Card`)
    session = namedCard.ok ? namedCard.session : session
  }
  if (deckCount > 0) {
    const counted = setSessionDeckEntryCount(session, cardId, deckCount)
    session = counted.ok ? counted.session : session
  }
  const named = confirmSessionProjectName(session, name)
  session = named.ok ? named.session : session

  const serialized = await withNodeBlob(() =>
    serializeCgnlp(session.project, {
      creatorVersion: '0.4.0',
      resolveAssetBytes: session.assets.toResolver(),
      requestedProjectName: name,
      now: () => new Date('2026-09-07T00:00:00.000Z'),
    }),
  )
  if (!serialized.ok) throw new Error(`fixture serialize failed: ${serialized.error.code}`)
  return {
    libraryId: asDeckLibraryId(`11ee0000-0000-4000-8000-${batch.toString(16).padStart(12, '0')}`),
    projectId: serialized.project.projectId,
    projectName: serialized.project.projectName ?? name,
    cgnlpBytes: serialized.bytes,
    createdAt: '2026-09-07T00:00:00.000Z',
    updatedAt: '2026-09-07T00:00:00.000Z',
    tags: [],
  }
}

// --- App render + navigation helpers ----------------------------------------

interface RenderOpts {
  readonly importCgnld?: typeof jsdomSafeImportCgnld
  readonly prepareCgnldImport?: typeof jsdomSafePrepare
  readonly build?: typeof buildPlayableDeck
}

function renderPlayApp(repo: FakeDeckLibrary, opts: RenderOpts = {}) {
  return render(
    <App
      initialSurface="developer"
      deckLibraryRepository={repo}
      importCgnld={opts.importCgnld ?? jsdomSafeImportCgnld}
      prepareCgnldImport={opts.prepareCgnldImport ?? jsdomSafePrepare}
      creatorBuildPlayableDeck={opts.build ?? fakeBuildPlayableDeck}
      creatorSerializePlayableDeck={serializePlayableDeck}
    />,
  )
}

const enterCreator = () => fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const nav = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const onPlayTable = () => screen.queryByRole('button', { name: 'Draw' }) !== null
const deckCount = () => screen.getByTestId('deck-count').textContent
const feedbackText = () => screen.queryByRole('alert')?.textContent ?? ''

async function awaitLibraryReady(): Promise<void> {
  await waitFor(() => {
    const region = deckListRegion()
    const settled =
      within(region).queryByTestId('deck-library-empty') !== null ||
      region.querySelector('.creator-library-rows') !== null
    expect(settled).toBe(true)
  })
}
async function awaitLibraryRow(name: string): Promise<HTMLElement> {
  await waitFor(() => expect(within(deckListRegion()).getByText(name)).toBeTruthy())
  const row = within(deckListRegion()).getByText(name).closest('li')
  if (!row) throw new Error(`no library row for ${name}`)
  return row
}
async function openStoredDeck(name: string): Promise<void> {
  fireEvent.click(within(await awaitLibraryRow(name)).getByRole('button', { name: '編集' }))
  await waitFor(() => {
    const dialog = screen.queryByRole('dialog')
    if (dialog) fireEvent.click(within(dialog).getByRole('button', { name: '保存しない' }))
    expect(screen.queryByRole('region', { name: 'Card list' })).toBeTruthy()
  })
}
async function playDeck(name: string): Promise<void> {
  fireEvent.click(within(await awaitLibraryRow(name)).getByRole('button', { name: 'このデッキで遊ぶ' }))
}

// ---------------------------------------------------------------------------

describe('App — Deck Library "このデッキで遊ぶ" → T-CGNL Main (Stage 8-4D)', () => {
  it('§28 §29 — seats the saved deck at the Play Table through the formal .cgnld boundary', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    const importSpy = vi.fn(jsdomSafeImportCgnld)
    renderPlayApp(repo, { importCgnld: importSpy })

    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await waitFor(() => expect(onPlayTable()).toBe(true))
    })

    // Landed on the Play Table with the imported deck seated fresh.
    expect(onPlayTable()).toBe(true)
    expect(deckCount()).toBe('2 cards')
    // The bytes went through Main's own Import boundary — App never shortcut Core.
    // (importSpy wraps the real importCgnldIntoFreshTable → prepare → commit.)
    expect(importSpy).toHaveBeenCalledTimes(1)
    const [arg] = importSpy.mock.calls[0] as [Blob]
    expect(typeof arg.arrayBuffer).toBe('function') // a real .cgnld byte source
    expect(arg.size).toBeGreaterThan(200) // non-trivial ZIP payload
  }, 20000)

  it('§30 — an inactive saved deck is a transient import: current Creator session is untouched', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 1))
    repo.seed(await makePlayableRecord('Deck B', 3))
    renderPlayApp(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A') // A active
    fireEvent.change(within(cardListRegion()).getByLabelText('カード名 1'), {
      target: { value: 'MY EDIT' },
    })
    nav('← デッキ一覧')

    await withNodeBlob(async () => {
      await playDeck('Deck B')
      await waitFor(() => expect(onPlayTable()).toBe(true))
    })
    expect(deckCount()).toBe('3 cards')

    // Back to the Creator: still deck A, still that edit, still associated with A.
    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    const rowA = await awaitLibraryRow('Deck A')
    expect(within(rowA).getByTestId('library-active-badge')).toBeTruthy()
    fireEvent.click(within(rowA).getByRole('button', { name: '編集' }))
    expect(
      (within(cardListRegion()).getByLabelText('カード名 1') as HTMLInputElement).value,
    ).toBe('MY EDIT')
  }, 20000)

  it('§31 — an active, clean deck plays in Main', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    renderPlayApp(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')

    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await waitFor(() => expect(onPlayTable()).toBe(true))
    })
    expect(deckCount()).toBe('2 cards')
  }, 20000)

  it('§32 — an active deck with unsaved edits refuses the Main load, changing nothing', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    renderPlayApp(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')

    await playDeck('Deck A')
    await waitFor(() => expect(feedbackText()).toContain('未保存の変更があります'))

    expect(onPlayTable()).toBe(false)
    expect(deckListRegion()).toBeTruthy()
    // still dirty, still associated
    expect(within(await awaitLibraryRow('Deck A')).getByTestId('library-active-unsaved')).toBeTruthy()
  }, 20000)

  it('§33 — the "作成中" pseudo-row offers no "このデッキで遊ぶ"', async () => {
    const repo = createFakeDeckLibrary()
    renderPlayApp(repo)
    enterCreator()
    await awaitLibraryReady()
    // Start a workspace so the "作成中" pseudo-row exists.
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await screen.findByRole('region', { name: 'Card list' })
    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))

    const draft = screen.getByTestId('deck-draft')
    expect(within(draft).queryByRole('button', { name: 'このデッキで遊ぶ' })).toBeNull()
  }, 20000)

  it('§34 — a Library record that vanished before the read fails gracefully', async () => {
    const base = createFakeDeckLibrary()
    base.seed(await makePlayableRecord('Deck A', 2))
    const repo: FakeDeckLibrary = {
      ...base,
      get: () => Promise.resolve({ ok: true, value: null }),
    }
    renderPlayApp(repo)

    enterCreator()
    await awaitLibraryReady()
    await playDeck('Deck A')
    await waitFor(() => expect(feedbackText()).toContain('対象のデッキが見つかりませんでした'))

    expect(onPlayTable()).toBe(false)
    expect(deckListRegion()).toBeTruthy()
  }, 20000)

  it('§35 — a malformed .cgnlp in the record is rejected; Main and Creator are untouched', async () => {
    const repo = createFakeDeckLibrary()
    const good = await makePlayableRecord('Deck A', 2)
    repo.seed({ ...good, cgnlpBytes: new Uint8Array([1, 2, 3, 4, 5]) })
    renderPlayApp(repo)

    enterCreator()
    await awaitLibraryReady()
    await playDeck('Deck A')
    await waitFor(() => expect(feedbackText()).toContain('本体用に変換できませんでした'))

    expect(onPlayTable()).toBe(false)
    expect(deckListRegion()).toBeTruthy()
  }, 20000)

  it('§36 — a PlayableDeck build failure aborts before any Main change', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    const failingBuild = (() =>
      Promise.resolve({
        ok: false as const,
        error: { code: 'INVALID_PROJECT', message: 'forced build failure' },
      })) as unknown as typeof buildPlayableDeck
    renderPlayApp(repo, { build: failingBuild })

    enterCreator()
    await awaitLibraryReady()
    await playDeck('Deck A')
    // Stage 9C-1: a build failure now shows the specific Japanese hint for its
    // code (INVALID_PROJECT -> deck contents), with the code kept in parens.
    await waitFor(() => expect(feedbackText()).toContain('デッキの内容を確認してください'))
    expect(feedbackText()).toContain('INVALID_PROJECT')

    expect(onPlayTable()).toBe(false)
  }, 20000)

  it('§9C-1 — a deck whose Card has a blank name still plays in Main (placeholder name)', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Blank Deck', 2, { blankCardName: true }))
    const importSpy = vi.fn(jsdomSafeImportCgnld)
    renderPlayApp(repo, { importCgnld: importSpy })

    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Blank Deck')
      await waitFor(() => expect(onPlayTable()).toBe(true))
    })

    expect(onPlayTable()).toBe(true)
    expect(deckCount()).toBe('2 cards')
    expect(importSpy).toHaveBeenCalledTimes(1) // went through Main's real .cgnld boundary
  }, 20000)

  // --- Stage 9C-1A — immediate "preparing" feedback + no global disable -------

  /** A `buildPlayableDeck` that stays pending until the test releases it with an error. */
  function deferredFailingBuild(): {
    build: typeof buildPlayableDeck
    fail: (code: string) => void
  } {
    let settle!: (r: Awaited<ReturnType<typeof buildPlayableDeck>>) => void
    const gate = new Promise<Awaited<ReturnType<typeof buildPlayableDeck>>>((r) => {
      settle = r
    })
    return {
      build: (() => gate) as unknown as typeof buildPlayableDeck,
      fail: (code) =>
        settle({ ok: false, error: { code, message: `forced ${code}` } } as Awaited<
          ReturnType<typeof buildPlayableDeck>
        >),
    }
  }

  it('§9C-1A-§9 §12 — pressing "このデッキで遊ぶ" shows "本体を準備しています…" at once, with no global pending', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    // a build that never settles during this test
    const neverBuild = (() => new Promise(() => {})) as unknown as typeof buildPlayableDeck
    renderPlayApp(repo, { build: neverBuild })

    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await waitFor(() => expect(feedbackText()).toContain('本体を準備しています'))
    })

    // still on the Deck Library, and the global `pending` flag never flipped
    // (Stage 9B-4: no Creator-wide disable fan-out for a Library direct-play).
    expect(onPlayTable()).toBe(false)
    expect(deckListRegion()).toBeTruthy()
    expect(screen.getByTestId('creator-unsaved').getAttribute('data-pending')).toBe('idle')

    // the button stays disabled (re-click guard) …
    const row = await awaitLibraryRow('Deck A')
    expect(
      (within(row).getByRole('button', { name: 'このデッキで遊ぶ' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // … but Deck Library disabled buttons do not show the "forbidden" cursor
    // (Stage 9C-1A NB — scoped to `.creator-deck-list`, global rule untouched).
    const css = readFileSync('src/ui/creator/creator.css', 'utf8')
    expect(css).toMatch(/\.creator-deck-list button:disabled\s*\{[^}]*cursor:\s*default/)
    expect(css).toMatch(/\.creator-app button:disabled\s*\{[^}]*cursor:\s*not-allowed/) // global rule kept
  }, 20000)

  it('§9C-1A-§11 — a build failure replaces "準備しています" with the error and stays retry-able', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    const g = deferredFailingBuild()
    renderPlayApp(repo, { build: g.build })

    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await waitFor(() => expect(feedbackText()).toContain('本体を準備しています'))
      g.fail('INVALID_PROJECT')
      await waitFor(() => expect(feedbackText()).toContain('デッキの内容を確認してください'))
    })

    expect(feedbackText()).not.toContain('準備しています')
    expect(onPlayTable()).toBe(false)
    // the row's "このデッキで遊ぶ" is usable again (busy cleared) — retry possible
    const row = await awaitLibraryRow('Deck A')
    expect(
      (within(row).getByRole('button', { name: 'このデッキで遊ぶ' }) as HTMLButtonElement).disabled,
    ).toBe(false)
  }, 20000)

  it('§37 §38 — a Main prepare failure never commits and never leaves the Creator surface', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    const failingImport = (() =>
      Promise.resolve({
        ok: false as const,
        error: { code: 'INVALID_ARCHIVE', message: 'forced prepare failure' },
      })) as unknown as typeof jsdomSafeImportCgnld
    renderPlayApp(repo, { importCgnld: failingImport })

    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await waitFor(() => expect(feedbackText()).toContain('本体への読み込みに失敗しました'))
    })

    expect(onPlayTable()).toBe(false)
    expect(deckListRegion()).toBeTruthy()
  }, 20000)

  it('§39 — Creator → play a library deck → Play Table → Creator keeps the edit', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    renderPlayApp(repo)

    enterCreator()
    await awaitLibraryReady()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await screen.findByRole('region', { name: 'Card list' })
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.change(within(cardListRegion()).getByLabelText('カード名 1'), {
      target: { value: 'ROUND TRIP' },
    })
    nav('← デッキ一覧')

    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await waitFor(() => expect(onPlayTable()).toBe(true))
    })
    expect(deckCount()).toBe('2 cards')

    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    nav('編集')
    expect(
      (within(cardListRegion()).getByLabelText('カード名 1') as HTMLInputElement).value,
    ).toBe('ROUND TRIP')
  }, 20000)

  it('§40 — the existing "Import .cgnld" file input still works', async () => {
    const repo = createFakeDeckLibrary()
    renderPlayApp(repo)
    // Never entered the Creator — the Play Table's own file import is untouched.
    expect(screen.getByLabelText('Import .cgnld')).toBeTruthy()
    const garbage = new File([new Uint8Array([1, 2, 3]).buffer], 'broken.cgnld', {
      type: 'application/octet-stream',
    })
    fireEvent.change(screen.getByLabelText('Import .cgnld'), { target: { files: [garbage] } })
    await waitFor(() => expect(feedbackText()).toContain('INVALID_ARCHIVE'))
    expect(deckCount()).toBe('4 cards')
  }, 20000)
})

// ---------------------------------------------------------------------------
// Cross-mount stale-unsaved race (Stage 8-4D Blocking fix)
// ---------------------------------------------------------------------------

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

const backToPlay = () => fireEvent.click(screen.getByRole('button', { name: 'Core play table' }))
const noticeText = () => screen.queryByTestId('direct-load-notice')?.textContent ?? ''
function beforeUnloadPrevented(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

/**
 * An `importCgnld` that blocks the FIRST call until `release()`, then runs it
 * for real; every later call passes straight through. Enough to hold one
 * in-flight direct load while a newer one completes.
 */
function heldImport(): {
  fn: typeof jsdomSafeImportCgnld
  reached: Promise<void>
  release(): void
} {
  const reachedD = deferred()
  const releaseD = deferred()
  let calls = 0
  return {
    reached: reachedD.promise,
    release: () => releaseD.resolve(),
    fn: async (file: Blob) => {
      calls += 1
      if (calls === 1) {
        reachedD.resolve()
        await releaseD.promise
      }
      return jsdomSafeImportCgnld(file)
    },
  }
}

/** Same shape as {@link heldImport} but for the Play-side file-picker prepare. */
function heldPrepare(): {
  fn: typeof jsdomSafePrepare
  reached: Promise<void>
  release(): void
} {
  const reachedD = deferred()
  const releaseD = deferred()
  let calls = 0
  return {
    reached: reachedD.promise,
    release: () => releaseD.resolve(),
    fn: async (file: Blob) => {
      calls += 1
      if (calls === 1) {
        reachedD.resolve()
        await releaseD.promise
      }
      return jsdomSafePrepare(file)
    },
  }
}

describe('App — Main direct load: cross-mount stale-unsaved race', () => {
  it('§23 — active clean deck, held load, then re-enter Creator and edit → result dropped', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    const held = heldImport()
    renderPlayApp(repo, { importCgnld: held.fn })

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A') // A active + clean
    nav('← デッキ一覧')

    // Start the direct load; the pipeline serialises (NodeBlob) then blocks at import.
    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await held.reached
    })

    // Creator ⇄ Play round trip, then dirty the active deck A.
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    nav('編集')
    fireEvent.change(within(cardListRegion()).getByLabelText('カード名 1'), {
      target: { value: 'RACE EDIT' },
    })
    nav('← デッキ一覧')

    held.release()

    // The stale result must NOT be adopted.
    await waitFor(() => expect(noticeText()).toContain('未保存の変更があります'))
    expect(onPlayTable()).toBe(false)
    expect(within(await awaitLibraryRow('Deck A')).getByTestId('library-active-badge')).toBeTruthy()
    expect(
      within(await awaitLibraryRow('Deck A')).getByTestId('library-active-unsaved'),
    ).toBeTruthy()
    expect(beforeUnloadPrevented()).toBe(true)

    // Main was never touched: the Play Table still shows the demo deck.
    backToPlay()
    expect(deckCount()).toBe('4 cards')
  }, 20000)

  it('§24 — active clean deck, held load, then open a different deck → result dropped, B kept', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    repo.seed(await makePlayableRecord('Deck B', 3))
    const held = heldImport()
    renderPlayApp(repo, { importCgnld: held.fn })

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')

    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await held.reached
    })

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck B') // association moves to B
    nav('← デッキ一覧')
    expect(within(await awaitLibraryRow('Deck B')).getByTestId('library-active-badge')).toBeTruthy()

    held.release()

    await waitFor(() => expect(noticeText()).toContain('デッキの状態が変更された'))
    expect(onPlayTable()).toBe(false)
    // current Creator is B, association is B.
    expect(within(await awaitLibraryRow('Deck B')).getByTestId('library-active-badge')).toBeTruthy()
    backToPlay()
    expect(deckCount()).toBe('4 cards')
  }, 20000)

  it('§25 — a newer direct load supersedes an older held one (same App)', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    repo.seed(await makePlayableRecord('Deck B', 3))
    const held = heldImport() // holds attempt #1; #2 passes through
    renderPlayApp(repo, { importCgnld: held.fn })

    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Deck A') // attempt #1 — held at import
      await held.reached
    })

    // Same App, fresh CreatorApp mount launches attempt #2.
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Deck B') // attempt #2 runs to completion → Play, deck B
      await waitFor(() => expect(onPlayTable()).toBe(true))
    })
    expect(deckCount()).toBe('3 cards')

    // Attempt #1 finally finishes — its generation is stale, so it must not
    // overwrite attempt #2's Main state, nor leave any UI trace.
    held.release()
    await new Promise((r) => setTimeout(r, 50))
    expect(deckCount()).toBe('3 cards')
    enterCreator()
    await awaitLibraryReady()
    expect(screen.queryByTestId('direct-load-notice')).toBeNull()
  }, 20000)

  it('§29 — a project-name draft dirtied after the load starts also drops the result', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    const held = heldImport()
    renderPlayApp(repo, { importCgnld: held.fn })

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')

    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await held.reached
    })

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    nav('編集')
    const nameInput = screen.getByRole('textbox', { name: 'デッキ名' })
    fireEvent.change(nameInput, { target: { value: 'Deck A renamed draft' } })
    nav('← デッキ一覧')

    held.release()
    await waitFor(() => expect(noticeText()).toContain('未保存の変更があります'))
    expect(onPlayTable()).toBe(false)
  }, 20000)

  it('§26 — inactive deck + dirty Creator still direct-loads normally (regression)', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 1))
    repo.seed(await makePlayableRecord('Deck B', 3))
    renderPlayApp(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A') // A active
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')

    await withNodeBlob(async () => {
      await playDeck('Deck B') // inactive target — allowed despite A being dirty
      await waitFor(() => expect(onPlayTable()).toBe(true))
    })
    expect(deckCount()).toBe('3 cards')

    // A's edit survived.
    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    expect(within(await awaitLibraryRow('Deck A')).getByTestId('library-active-badge')).toBeTruthy()
  }, 20000)
})

/** A real `.cgnld v1` file (fake card renderer) with `cards` copies of one card. */
async function makeCgnldFile(name: string, cards: number): Promise<File> {
  const record = await makePlayableRecord(name, cards)
  const res = await withNodeBlob(() =>
    buildCgnldBytesFromRecord(record, {
      buildPlayableDeck: fakeBuildPlayableDeck,
      serializePlayableDeck,
    }),
  )
  if (!res.ok) throw new Error(`fixture .cgnld build failed: ${res.error.code}`)
  return new File([res.bytes.slice().buffer as ArrayBuffer], `${name}.cgnld`, {
    type: 'application/octet-stream',
  })
}
const importInput = () => screen.getByLabelText('Import .cgnld') as HTMLInputElement

describe('App — Main import generation: latest-wins across direct load & file import', () => {
  it('Blocking 1 — a dirty edit not yet effect-flushed is still seen by an old completion', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    const held = heldImport()
    renderPlayApp(repo, { importCgnld: held.fn })

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A') // A active + clean
    nav('← デッキ一覧')
    await withNodeBlob(async () => {
      await playDeck('Deck A')
      await held.reached
    })

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    nav('編集')

    // Release the held import (its re-check is now a pending microtask), then
    // dirty A with a *native* click — no `act()` wrapper, so React has NOT
    // flushed the passive effect a stale unsaved-mirror would depend on. The
    // re-check must still read the new dirty state (it comes from a ref the edit
    // updated synchronously).
    held.release()
    const addButton = within(cardListRegion()).getByRole('button', { name: 'カードを追加' })
    addButton.click()
    await new Promise((r) => setTimeout(r, 0))

    await waitFor(() => expect(noticeText()).toContain('未保存の変更があります'))
    expect(onPlayTable()).toBe(false)
    backToPlay()
    expect(deckCount()).toBe('4 cards') // Main never touched
  }, 20000)

  it('Blocking 2 — file Import #1 pending, Library direct load #2 wins; stale file #1 is dropped', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck B', 3))
    const fileA = await makeCgnldFile('File A', 6)
    const held = heldPrepare() // holds the file Import prepare (call #1); direct load passes through
    renderPlayApp(repo, { prepareCgnldImport: held.fn })

    // #1: a file Import that blocks at the boundary.
    fireEvent.change(importInput(), { target: { files: [fileA] } })
    await held.reached
    expect(deckCount()).toBe('4 cards') // demo deck, import still pending

    // #2: a Deck Library direct load that completes normally.
    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Deck B')
      await waitFor(() => expect(onPlayTable()).toBe(true))
    })
    expect(deckCount()).toBe('3 cards') // deck B seated

    // #1 finally resolves — its generation is stale, so it must not overwrite B.
    held.release()
    await new Promise((r) => setTimeout(r, 50))
    expect(deckCount()).toBe('3 cards')
    expect(feedbackText()).not.toContain('Imported .cgnld')
  }, 20000)

  it('§13/§27 — Library direct load #1 pending, file Import #2 wins; stale direct #1 is dropped', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makePlayableRecord('Deck A', 2))
    const fileB = await makeCgnldFile('File B', 6)
    const held = heldImport() // holds the direct load (call #1); file Import passes through

    renderPlayApp(repo, { importCgnld: held.fn })
    enterCreator()
    await awaitLibraryReady()
    await withNodeBlob(async () => {
      await playDeck('Deck A') // #1 — held at import
      await held.reached
    })

    // #2: back to Play, run a real file Import to completion.
    backToPlay()
    fireEvent.change(importInput(), { target: { files: [fileB] } })
    await waitFor(() => expect(feedbackText()).toContain('Imported .cgnld'))
    expect(deckCount()).toBe('6 cards')

    // #1 resolves last — stale generation. It must not overwrite the file
    // result, must not corrupt the file Import's feedback, and must leave no
    // direct-load notice behind.
    held.release()
    await new Promise((r) => setTimeout(r, 50))
    expect(deckCount()).toBe('6 cards')
    expect(feedbackText()).toContain('Imported .cgnld')
    fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
    await awaitLibraryReady()
    expect(screen.queryByTestId('direct-load-notice')).toBeNull()
  }, 20000)

  it('§38 — a normal file Import still seats its deck at the Play Table', async () => {
    const repo = createFakeDeckLibrary()
    renderPlayApp(repo)
    const file = await makeCgnldFile('Solo', 5)

    fireEvent.change(importInput(), { target: { files: [file] } })
    await waitFor(() => expect(feedbackText()).toContain('Imported .cgnld'))
    expect(deckCount()).toBe('5 cards')
  }, 20000)
})
