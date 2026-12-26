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
import App from '../../../src/App'
import {
  renameLibraryRecord,
  setLibraryRecordTags,
} from '../../../src/ui/creator/creatorLibrary'
import { createFakeDeckLibrary, makeLibraryRecord, type FakeDeckLibrary } from './fakeDeckLibrary'

// Real `.cgnlp` serialisation / import runs through these flows; give async
// settles a generous default under a loaded full-suite run.
const waitFor: typeof rtlWaitFor = (cb, options) =>
  rtlWaitFor(cb, { timeout: 8000, ...options })

const RealBlob = globalThis.Blob
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  globalThis.Blob = NodeBlob as unknown as typeof Blob
})
afterAll(() => {
  globalThis.Blob = RealBlob
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const enterCreator = () => fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
const backToPlay = () => fireEvent.click(screen.getByRole('button', { name: 'Core play table' }))
const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const nav = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

/**
 * "保存" now lives on the editing toolbar. Step into the currently-open deck
 * (from the Library, via its 編集 button) if needed, then click it.
 */
async function saveOpenDeck(): Promise<void> {
  if (screen.queryByRole('region', { name: 'Card list' }) === null) {
    // Every saved deck now shows "編集"; step in via the open workspace's row —
    // the "作成中" pseudo-row (unregistered) or the active Library row (registered).
    const draft = screen.queryByTestId('deck-draft')
    const activeRow = screen.queryByTestId('library-active-badge')?.closest('li') ?? null
    const scope = (draft ?? activeRow) as HTMLElement | null
    if (!scope) throw new Error('saveOpenDeck: no open workspace to step into')
    fireEvent.click(within(scope).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
  }
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', { name: '保存' }),
  )
  // Return to the Deck Library, where the library-state assertions expect to be.
  fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
  await waitFor(() => expect(deckListRegion()).toBeTruthy())
}

function beforeUnloadIsPrevented(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

async function awaitLibraryReady(): Promise<void> {
  await waitFor(() => {
    const region = deckListRegion()
    const settled =
      within(region).queryByTestId('deck-library-empty') !== null ||
      region.querySelector('.creator-library-rows') !== null
    expect(settled).toBe(true)
  })
}

/** Wait until a named Library row is on screen, then return it. */
async function awaitLibraryRow(name: string): Promise<HTMLElement> {
  await waitFor(() => expect(within(deckListRegion()).getByText(name)).toBeTruthy())
  return libraryRow(name)
}

function libraryRow(name: string): HTMLElement {
  const row = within(deckListRegion()).getByText(name).closest('li')
  if (!row) throw new Error(`no library row for ${name}`)
  return row
}

/** From a fresh Creator (unregistered), open a seeded deck past the switch dialog. */
async function openStoredDeck(name: string): Promise<void> {
  // First open from a fresh Creator: no workspace yet, so no unsaved prompt.
  await switchToDeck(name)
}

/** Open a deck; dismiss the unsaved-switch dialog only if the current deck was dirty. */
async function switchToDeck(name: string): Promise<void> {
  fireEvent.click(within(await awaitLibraryRow(name)).getByRole('button', { name: '編集' }))
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog') !== null ||
        screen.queryByRole('region', { name: 'Card list' }) !== null,
    ).toBe(true),
  )
  const dialog = screen.queryByRole('dialog')
  if (dialog) fireEvent.click(within(dialog).getByRole('button', { name: '保存しない' }))
  await waitFor(() => expect(cardListRegion()).toBeTruthy())
}

const isActive = (name: string) =>
  within(libraryRow(name)).queryByTestId('library-active-badge') !== null

function renderAppWith(repo: FakeDeckLibrary) {
  return render(<App initialSurface="developer" deckLibraryRepository={repo} />)
}

describe('App — Deck Library association survives Creator ⇄ Play (Blocking 1)', () => {
  it('§21 Case A — Open A, round-trip through Play, A is still the active deck', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')
    expect(within(libraryRow('Deck A')).getByTestId('library-active-badge')).toBeTruthy()

    // Round-trip through the Play Table (CreatorApp unmounts and remounts).
    backToPlay()
    expect(screen.getByRole('button', { name: 'Draw' })).toBeTruthy()
    enterCreator()
    await awaitLibraryReady()

    const row = await awaitLibraryRow('Deck A')
    await waitFor(() =>
      expect(within(row).getByTestId('library-active-badge')).toBeTruthy(),
    )
    expect(within(row).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(within(row).queryByRole('button', { name: '開く' })).toBeNull()
    expect(screen.queryByTestId('deck-draft')).toBeNull() // no "作成中" pseudo-row
  })

  it('§22 — saving after the round-trip updates deck A, never creates a new record', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')

    // Edit, then round-trip.
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')
    backToPlay()
    enterCreator()
    await awaitLibraryReady()

    await saveOpenDeck()
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('ライブラリに保存しました'),
    )

    expect(repo.records()).toHaveLength(1)
    expect(repo.records()[0].projectName).toBe('Deck A')
    // The updated record still carries deck A's identity.
    const stored = new TextDecoder().decode(repo.records()[0].cgnlpBytes)
    expect(stored).toContain('Deck A')
  })

  it('§23 — a clean active deck keeps its association across the round-trip', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')
    // No edits — still clean and still active.
    backToPlay()
    enterCreator()
    await awaitLibraryReady()

    const row = await awaitLibraryRow('Deck A')
    await waitFor(() => expect(within(row).getByTestId('library-active-badge')).toBeTruthy())
    expect(within(row).queryByRole('button', { name: '開く' })).toBeNull()
  })

  it('§24 — a freshly created unregistered Project stays unregistered across the round-trip', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    // Nothing open yet -> no pseudo-row.
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    // Start a new deck explicitly.
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    nav('← デッキ一覧')
    expect(screen.getByTestId('deck-draft')).toBeTruthy()

    backToPlay()
    enterCreator()
    await awaitLibraryReady()

    expect(screen.getByTestId('deck-draft')).toBeTruthy() // still the unregistered workspace
    const row = await awaitLibraryRow('Deck A')
    expect(within(row).queryByTestId('library-active-badge')).toBeNull()
    expect(within(row).getByRole('button', { name: '編集' })).toBeTruthy()
  })

  it('§25 — deleting the active deck tears down its workspace (no "作成中" ghost)', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')

    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '削除' }))
    // Stage 9C-8 — the deleted deck's session is dropped and the workspace
    // closed: back to the empty Deck Library, no "作成中" pseudo-row ghost, and
    // nothing left unsaved to guard.
    await waitFor(() => expect(screen.getByTestId('deck-library-empty')).toBeTruthy())
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(screen.queryByTestId('library-active-badge')).toBeNull()
    expect(beforeUnloadIsPrevented()).toBe(false)

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(screen.getByTestId('deck-library-empty')).toBeTruthy()
  })
})

describe('App — cross-mount Library rename/delete stale-association race', () => {
  it('§19 §27 — a held rename from mount #1 does not clear the association mount #2 opened', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    renderAppWith(repo)

    // Mount #1: A active, start renaming A but hold the repository write.
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')
    fireEvent.click(within(await awaitLibraryRow('Deck A')).getByRole('button', { name: '名前変更' }))
    fireEvent.change(within(libraryRow('Deck A')).getByLabelText('新しいデッキ名'), {
      target: { value: 'Deck A renamed' },
    })
    repo.holdNextPut()
    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '名前を保存' }))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // Mount #2: leave to Play, come back, open B → association is now B.
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    await switchToDeck('Deck B')
    nav('← デッキ一覧')
    await waitFor(() => expect(isActive('Deck B')).toBe(true))

    // The stale rename from mount #1 finally completes.
    repo.releasePut()
    // §16 — the rename result is persisted to storage regardless.
    await waitFor(() =>
      expect(repo.records().map((r) => r.projectName).sort()).toEqual([
        'Deck A renamed',
        'Deck B',
      ]),
    )

    // §4 §14 — the stale mount-#1 completion did NOT touch B's association.
    expect(within(libraryRow('Deck B')).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(within(libraryRow('Deck B')).queryByRole('button', { name: '開く' })).toBeNull()
    expect(screen.queryByTestId('deck-draft')).toBeNull()

    // §21 — editing then saving B updates B, does not create a new record (A + B).
    fireEvent.click(within(libraryRow('Deck B')).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', { name: '保存' }),
    )
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('ライブラリに保存しました'),
    )
    expect(repo.records()).toHaveLength(2)
  })

  it('§20 §27 — a held delete from mount #1 does not clear the association mount #2 opened', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')

    vi.stubGlobal('confirm', vi.fn(() => true))
    repo.holdNextDelete()
    fireEvent.click(within(await awaitLibraryRow('Deck A')).getByRole('button', { name: '削除' }))
    await waitFor(() => expect(repo.isDeleteHeld()).toBe(true))

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    await switchToDeck('Deck B')
    nav('← デッキ一覧')
    await waitFor(() => expect(isActive('Deck B')).toBe(true))

    repo.releaseDelete()
    // §17 — the delete result is persisted regardless.
    await waitFor(() => expect(repo.records().map((r) => r.projectName)).toEqual(['Deck B']))

    // §6 — B keeps its association; not de-associated, not a pseudo-row.
    expect(within(libraryRow('Deck B')).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(within(libraryRow('Deck B')).queryByRole('button', { name: '開く' })).toBeNull()
    expect(screen.queryByTestId('deck-draft')).toBeNull()

    // §22 — editing then saving B updates B, no new record.
    fireEvent.click(within(libraryRow('Deck B')).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', { name: '保存' }),
    )
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('ライブラリに保存しました'),
    )
    expect(repo.records()).toHaveLength(1)
  })

  it('§26 — repeated cross-mount pending ops never clobber the latest association', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    renderAppWith(repo)

    // Mount #1: A active, start a held rename of A.
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')
    fireEvent.click(within(await awaitLibraryRow('Deck A')).getByRole('button', { name: '名前変更' }))
    fireEvent.change(within(libraryRow('Deck A')).getByLabelText('新しいデッキ名'), {
      target: { value: 'A-renamed' },
    })
    repo.holdNextPut()
    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '名前を保存' }))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // Mount #2 → open B, then mount #3 → back to B again.
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    await switchToDeck('Deck B')
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    await waitFor(() => expect(isActive('Deck B')).toBe(true))

    // The mount-#1 rename resolves last of all.
    repo.releasePut()
    await waitFor(() =>
      expect(repo.records().some((r) => r.projectName === 'A-renamed')).toBe(true),
    )

    expect(within(libraryRow('Deck B')).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
  })

  it('§25 — renaming an inactive deck never touches the active association', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck B') // B active
    nav('← デッキ一覧')
    await waitFor(() => expect(isActive('Deck B')).toBe(true))

    // Rename inactive A.
    fireEvent.click(within(await awaitLibraryRow('Deck A')).getByRole('button', { name: '名前変更' }))
    fireEvent.change(within(libraryRow('Deck A')).getByLabelText('新しいデッキ名'), {
      target: { value: 'Deck A3' },
    })
    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '名前を保存' }))
    await waitFor(() => expect(within(deckListRegion()).getByText('Deck A3')).toBeTruthy())

    expect(isActive('Deck B')).toBe(true)
    expect(screen.queryByTestId('deck-draft')).toBeNull()
  })
})

describe('App — existing Library mutations cannot undo a newer delete', () => {
  it('rejects a held rename after cross-mount delete without renaming the current Project', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')

    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '名前変更' }))
    fireEvent.change(within(libraryRow('Deck A')).getByLabelText('新しいデッキ名'), {
      target: { value: 'Old Rename' },
    })
    repo.holdNextPut()
    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '名前を保存' }))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(await awaitLibraryRow('Deck A')).getByRole('button', { name: '削除' }))
    await waitFor(() => expect(repo.records()).toHaveLength(0))

    repo.releasePut()
    await waitFor(() => expect(repo.isPutHeld()).toBe(false))
    expect(repo.records()).toHaveLength(0)
    // Stage 9C-8 — the active deck's workspace was torn down on delete, so there
    // is no "作成中" ghost for the stale write to have any bearing on.
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(screen.queryByTestId('library-active-badge')).toBeNull()

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    expect(screen.getByTestId('deck-library-empty')).toBeTruthy()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
  })

  it('rejects a held tag update after cross-mount delete without recreating the record', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')

    const tagInput = within(libraryRow('Deck A')).getByLabelText('Deck A にタグを追加')
    fireEvent.change(tagInput, { target: { value: 'pending-tag' } })
    repo.holdNextPut()
    fireEvent.keyDown(tagInput, { key: 'Enter' })
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(await awaitLibraryRow('Deck A')).getByRole('button', { name: '削除' }))
    await waitFor(() => expect(repo.records()).toHaveLength(0))

    repo.releasePut()
    await waitFor(() => expect(repo.isPutHeld()).toBe(false))
    expect(repo.records()).toHaveLength(0)
    // Stage 9C-8 — no "作成中" ghost after deleting the active deck.
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(screen.queryByTestId('library-active-badge')).toBeNull()

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    expect(screen.getByTestId('deck-library-empty')).toBeTruthy()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
  })

  it('rejects rename when a newer tag update changed its expected snapshot', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    const libraryId = repo.records()[0].libraryId

    repo.holdNextPut()
    const pendingRename = renameLibraryRecord(repo, libraryId, 'Old Rename')
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))
    const newerTags = await setLibraryRecordTags(repo, libraryId, ['newer'])
    expect(newerTags.ok).toBe(true)

    repo.releasePut()
    const result = await pendingRename
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('LIBRARY_WRITE_CONFLICT')
    expect(repo.records()[0].projectName).toBe('Deck A')
    expect(repo.records()[0].tags).toEqual(['newer'])
  })

  it('rejects tag update when a newer rename changed its expected snapshot', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A', tags: ['original'] }))
    const libraryId = repo.records()[0].libraryId

    repo.holdNextPut()
    const pendingTags = setLibraryRecordTags(repo, libraryId, ['old-pending'])
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))
    const newerRename = await renameLibraryRecord(repo, libraryId, 'Newer Name')
    expect(newerRename.ok).toBe(true)

    repo.releasePut()
    const result = await pendingTags
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('LIBRARY_WRITE_CONFLICT')
    expect(repo.records()[0].projectName).toBe('Newer Name')
    expect(repo.records()[0].tags).toEqual(['original'])
  })
})

describe('App — stale Save completion cannot undo a newer Library association or delete', () => {
  it('§18 — delete wins when an active Save reaches its atomic write after cross-mount delete', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    // Mount #1: A active + dirty. Hold before the repository's atomic
    // compare-and-put section, i.e. while no put transaction exists yet.
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')
    repo.holdNextPut()
    await saveOpenDeck()
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // Mount #2: delete A → association clears and its workspace is torn down
    // (Stage 9C-8: no "作成中" ghost, nothing left unsaved).
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(await awaitLibraryRow('Deck A')).getByRole('button', { name: '削除' }))
    await waitFor(() => expect(screen.getByTestId('deck-library-empty')).toBeTruthy())
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    await waitFor(() =>
      expect(repo.records().some((record) => record.projectName === 'Deck A')).toBe(false),
    )

    // The stale active Save from mount #1 reaches the atomic condition after
    // delete. Absence fails the expected-record check: no recreation, no clean
    // session adoption, and no association restoration.
    repo.releasePut()
    await waitFor(() => expect(repo.isPutHeld()).toBe(false))
    expect(repo.records().some((record) => record.projectName === 'Deck A')).toBe(false)
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(screen.queryByTestId('library-active-badge')).toBeNull()
    expect(beforeUnloadIsPrevented()).toBe(false)

    // A fresh list read on another Creator mount must still see A as deleted.
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    expect(screen.getByTestId('deck-library-empty')).toBeTruthy()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(screen.queryByTestId('library-active-badge')).toBeNull()
  })

  it('a replacement Save aborts its switch when the active record is deleted before write', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')

    repo.holdNextPut()
    fireEvent.click(within(await awaitLibraryRow('Deck B')).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // A later mount deletes the save destination before the old replacement
    // flow creates its put transaction.
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    vi.stubGlobal('confirm', vi.fn(() => true))
    fireEvent.click(within(await awaitLibraryRow('Deck A')).getByRole('button', { name: '削除' }))
    await waitFor(() =>
      expect(repo.records().some((record) => record.projectName === 'Deck A')).toBe(false),
    )

    repo.releasePut()
    await waitFor(() => expect(repo.isPutHeld()).toBe(false))
    expect(repo.records().map((record) => record.projectName)).toEqual(['Deck B'])
    // Stage 9C-8 — deleting the (still-active) save source tore down its
    // workspace: no ghost, B never became active, nothing left to guard.
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(isActive('Deck B')).toBe(false)
    expect(screen.queryByTestId('library-active-badge')).toBeNull()
    expect(beforeUnloadIsPrevented()).toBe(false)
  })

  it('§19 — a normal active Save updates that record and keeps the association', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')

    await saveOpenDeck()
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('ライブラリに保存しました'),
    )

    expect(repo.records()).toHaveLength(1)
    expect(repo.records()[0].projectName).toBe('Deck A')
    expect(isActive('Deck A')).toBe(true)
    expect(screen.queryByTestId('deck-draft')).toBeNull()
  })

  it('§20 — an unregistered Save promotes the association to the new record', async () => {
    const repo = createFakeDeckLibrary()
    renderAppWith(repo)

    enterCreator()
    await awaitLibraryReady()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    const nameInput = screen.getByRole('textbox', { name: 'デッキ名' })
    fireEvent.change(nameInput, { target: { value: 'Brand New' } })
    fireEvent.blur(nameInput)
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')

    await saveOpenDeck()
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('deck-draft')).toBeNull())
    expect(isActive(repo.records()[0].projectName)).toBe(true)
  })

  it('§21 — a held unregistered Save does not repoint an association a later mount set', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    renderAppWith(repo)

    // Mount #1: unregistered + dirty, start Save, hold the write.
    enterCreator()
    await awaitLibraryReady()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')
    repo.holdNextPut()
    await saveOpenDeck()
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // Mount #2: open B → association is B.
    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    await switchToDeck('Deck B')
    nav('← デッキ一覧')
    await waitFor(() => expect(isActive('Deck B')).toBe(true))

    // The stale unregistered Save completes: commitActiveLibraryId(null, newId)
    // must be a no-op because the current association is B, not null.
    repo.releasePut()
    await waitFor(() => expect(repo.isPutHeld()).toBe(false))
    await waitFor(() => expect(isActive('Deck B')).toBe(true))
    expect(within(libraryRow('Deck B')).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
  })
})
