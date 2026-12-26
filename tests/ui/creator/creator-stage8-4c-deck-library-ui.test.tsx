/** @vitest-environment jsdom */
/// <reference types="node" />

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor as rtlWaitFor,
  within,
} from '@testing-library/react'
import { Blob as NodeBlob } from 'node:buffer'
import { useEffect } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// Every spec here drives real `.cgnlp` serialisation / import through the fake
// Library; under a loaded full-suite run the async settle can exceed the 1s
// default, so give `waitFor` a generous ceiling everywhere.
const waitFor: typeof rtlWaitFor = (cb, options) =>
  rtlWaitFor(cb, { timeout: 8000, ...options })
import type { CreatorRuntime } from '../../../src/creator'
import { CreatorApp } from '../../../src/ui/creator/CreatorApp'
import {
  confirmSessionProjectName,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { useCommittableSession } from './sessionHarness'
import { createFakeDeckLibrary, makeLibraryRecord, type FakeDeckLibrary } from './fakeDeckLibrary'

// jsdom's Blob polyfill lacks `.stream()`, which @zip.js/zip.js needs to write a
// `.cgnlp`. These tests exercise real serialisation, so use Node's Blob.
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

// A whole-session replacement with unsaved work opens the 3-way in-app dialog
// (not window.confirm). Its body text, regardless of the flavour of "unsaved".
const DIALOG_BODY = /未保存のデッキがあります/

function queueRuntime(): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const n = (index++).toString(16).padStart(12, '0')
      return `0c0c0c0c-0000-4000-8000-${n}`
    },
    now: () => new Date('2026-09-07T09:00:00.000Z'),
  }
}

interface Probe {
  current: CreatorSession | null
}

/** Lets a test move the current session forward without any UI (race repros). */
interface ForceRef {
  current: (next: CreatorSession) => void
}

function Harness({
  repo,
  probeRef,
  forceRef,
  runtime,
}: {
  repo: FakeDeckLibrary
  probeRef: Probe
  forceRef: ForceRef
  runtime: Partial<CreatorRuntime>
}) {
  const { session, commitSession, forceSession } = useCommittableSession()
  useEffect(() => {
    probeRef.current = session
    forceRef.current = forceSession
  }, [session, probeRef, forceRef, forceSession])
  return (
    <CreatorApp
      session={session}
      commitSession={commitSession}
      runtime={runtime}
      deckLibraryRepository={repo}
    />
  )
}

function renderApp(repo: FakeDeckLibrary): { probeRef: Probe; forceRef: ForceRef } {
  const probeRef: Probe = { current: null }
  const forceRef: ForceRef = { current: () => undefined }
  render(<Harness repo={repo} probeRef={probeRef} forceRef={forceRef} runtime={queueRuntime()} />)
  return { probeRef, forceRef }
}

const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const nav = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

/** Get onto the editing screen, starting a new workspace if none is open yet. */
async function toCardList(): Promise<void> {
  if (screen.queryByRole('region', { name: 'Card list' }) !== null) return
  // Step into the open workspace via its own row's 編集 — the "作成中" pseudo-row
  // (unregistered) or the active Library row (registered) — else start fresh.
  const draft = screen.queryByTestId('deck-draft')
  const activeRow = screen.queryByTestId('library-active-badge')?.closest('li') ?? null
  const scope = (draft ?? activeRow) as HTMLElement | null
  if (scope) fireEvent.click(within(scope).getByRole('button', { name: '編集' }))
  else fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
  await waitFor(() => expect(cardListRegion()).toBeTruthy())
}

/** "保存" now lives on the editing toolbar; drive it, then return to the Library. */
async function saveToLibrary(): Promise<void> {
  await toCardList()
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Actions' })).getByRole('button', { name: '保存' }),
  )
  nav('← デッキ一覧')
  await waitFor(() => expect(deckListRegion()).toBeTruthy())
}

// The 3-way "unsaved deck" replacement dialog. Library Open / New / Load are
// async up to the dialog, so the choice helpers wait for it to mount first.
const replacementDialog = () => screen.queryByRole('dialog')
const awaitReplacementDialog = () =>
  waitFor(() => expect(replacementDialog()).toBeTruthy())
async function awaitDialog(): Promise<HTMLElement> {
  await awaitReplacementDialog()
  return replacementDialog() as HTMLElement
}
async function dialogSave(): Promise<void> {
  await awaitReplacementDialog()
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
}
async function dialogDiscard(): Promise<void> {
  await awaitReplacementDialog()
  fireEvent.click(screen.getByRole('button', { name: '保存しない' }))
}
async function dialogCancel(): Promise<void> {
  await awaitReplacementDialog()
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
}

function libraryRow(name: string): HTMLElement {
  const heading = within(deckListRegion()).getByText(name)
  const row = heading.closest('li')
  if (!row) throw new Error(`no library row for ${name}`)
  return row
}

/** Flush the initial (and any later) `repository.list()` before touching rows. */
async function awaitLibraryReady(): Promise<void> {
  await waitFor(() => {
    const region = deckListRegion()
    const settled =
      within(region).queryByTestId('deck-library-empty') !== null ||
      within(region).queryByTestId('deck-library-error') !== null ||
      region.querySelector('.creator-library-rows') !== null
    expect(settled).toBe(true)
  })
}

async function makeCurrentSessionDirty(): Promise<void> {
  await toCardList()
  fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
  nav('← デッキ一覧')
}

/** The Project name input is on the card list, not the Deck Library screen. */
async function setCurrentProjectName(name: string): Promise<void> {
  await toCardList()
  const input = screen.getByRole('textbox', { name: 'デッキ名' })
  fireEvent.change(input, { target: { value: name } })
  fireEvent.blur(input)
  nav('← デッキ一覧')
}

/** The visible dirty indicator is hidden on the Deck Library screen; use the probe. */
const sessionIsClean = () =>
  screen.getByTestId('creator-unsaved').getAttribute('data-session-dirty') === 'false'

describe('Stage 8-4C — Deck Library list states (§61)', () => {
  it('shows the empty state when there are no stored decks', async () => {
    renderApp(createFakeDeckLibrary())
    await waitFor(() => expect(screen.getByTestId('deck-library-empty')).toBeTruthy())
    expect(within(deckListRegion()).getAllByRole('button', { name: /新しいデッキ/ }).length).toBeGreaterThan(
      0,
    )
  })

  it('lists stored decks (summary only) once loaded', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Aggro Deck' }))
    repo.seed(await makeLibraryRecord({ name: 'Control Deck' }))
    renderApp(repo)

    await waitFor(() => expect(within(deckListRegion()).getByText('Aggro Deck')).toBeTruthy())
    expect(within(deckListRegion()).getByText('Control Deck')).toBeTruthy()
  })

  it('shows an inline error (not a global alert) when the list fails to load', async () => {
    const repo = createFakeDeckLibrary()
    repo.setFail('list', 'LIBRARY_READ_FAILED')
    renderApp(repo)

    await waitFor(() => expect(screen.getByTestId('deck-library-error')).toBeTruthy())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByTestId('deck-library-empty')).toBeNull()
  })
})

describe('Stage 8-4C — save the current deck to the Library (§62)', () => {
  it('saves, cleans the session, refreshes the list, and marks the active deck', async () => {
    const repo = createFakeDeckLibrary()
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    expect(probeRef.current?.dirty).toBe(true)

    await saveToLibrary()

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('ライブラリに保存しました'))
    expect(repo.records()).toHaveLength(1)
    expect(sessionIsClean()).toBe(true)
    expect(within(deckListRegion()).getByTestId('library-active-badge')).toBeTruthy()
    expect(within(deckListRegion()).queryByText('開いています')).toBeNull()
  })

  it('overwrites the same entry on a second save (no duplicate rows)', async () => {
    const repo = createFakeDeckLibrary()
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    await saveToLibrary()
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    const firstId = repo.records()[0].libraryId

    // Edit again, save again — same record, no duplicate.
    await toCardList()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    nav('← デッキ一覧')
    expect(probeRef.current?.dirty).toBe(true)
    await saveToLibrary()

    await waitFor(() => expect(sessionIsClean()).toBe(true))
    expect(repo.records()).toHaveLength(1)
    expect(repo.records()[0].libraryId).toBe(firstId)
  })
})

describe('Stage 8-4C — open a deck from the Library (§63–66, §73)', () => {
  it('prompts before opening while the current deck is unsaved, then adopts the deck on "保存しない"', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Library Deck' }))
    const { probeRef } = renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Library Deck'))

    fireEvent.click(within(libraryRow('Library Deck')).getByRole('button', { name: '編集' }))

    expect(within(await awaitDialog()).getByText(DIALOG_BODY)).toBeTruthy()
    await dialogDiscard()

    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    expect(probeRef.current?.project.projectName).toBe('Library Deck')
    nav('← デッキ一覧')
    expect(within(libraryRow('Library Deck')).getByTestId('library-active-badge')).toBeTruthy()
  })

  it('keeps the exact session when the switch dialog is cancelled', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Library Deck' }))
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    const dirty = probeRef.current

    fireEvent.click(within(libraryRow('Library Deck')).getByRole('button', { name: '編集' }))
    expect(await awaitDialog()).toBeTruthy()
    await dialogCancel()

    expect(replacementDialog()).toBeNull()
    expect(deckListRegion()).toBeTruthy()
    expect(probeRef.current).toBe(dirty)
    expect(probeRef.current?.dirty).toBe(true)
  })

  it('adopts the candidate when the switch proceeds without saving', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Library Deck' }))
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    const dirty = probeRef.current

    fireEvent.click(within(libraryRow('Library Deck')).getByRole('button', { name: '編集' }))
    await dialogDiscard()

    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    expect(probeRef.current).not.toBe(dirty)
    expect(probeRef.current?.project.projectName).toBe('Library Deck')
    expect(probeRef.current?.dirty).toBe(false)
  })

  it('reports a broken record without a dialog and without changing the session', async () => {
    const repo = createFakeDeckLibrary()
    const good = await makeLibraryRecord({ name: 'Broken Deck' })
    repo.seed({ ...good, cgnlpBytes: new Uint8Array([1, 2, 3, 4, 5]) })
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    const before = probeRef.current

    fireEvent.click(within(libraryRow('Broken Deck')).getByRole('button', { name: '編集' }))

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('読み込めませんでした'),
    )
    expect(replacementDialog()).toBeNull()
    expect(deckListRegion()).toBeTruthy()
    expect(probeRef.current).toBe(before)
  })

  it('§73 — an unsaved current session (e.g. from a fresh template) still prompts on Library Open', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true)) // for the template-editor leave guard only
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Library Deck' }))
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()

    await toCardList()
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Templates' })).getByRole('button', {
        name: 'テンプレートを追加',
      }),
    )
    fireEvent.change(
      within(screen.getByRole('region', { name: 'Template editor' })).getByLabelText('テンプレート名'),
      { target: { value: 'Scratch' } },
    )
    nav('← カード一覧')
    nav('← デッキ一覧')
    const dirty = probeRef.current
    expect(dirty?.dirty).toBe(true)

    fireEvent.click(within(libraryRow('Library Deck')).getByRole('button', { name: '編集' }))

    expect(await awaitDialog()).toBeTruthy()
    await dialogCancel()
    expect(deckListRegion()).toBeTruthy()
    expect(probeRef.current).toBe(dirty)
  })
})

describe('Stage 8-4C — rename (§67)', () => {
  it('rewrites the .cgnlp name and metadata under the same libraryId, keeping tags', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Old Name', tags: ['keep'] }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Old Name'))
    const idBefore = repo.records()[0].libraryId

    fireEvent.click(within(libraryRow('Old Name')).getByRole('button', { name: '名前変更' }))
    const input = within(libraryRow('Old Name')).getByLabelText('新しいデッキ名') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'New Name' } })
    fireEvent.click(within(libraryRow('Old Name')).getByRole('button', { name: '名前を保存' }))

    await waitFor(() => expect(within(deckListRegion()).getByText('New Name')).toBeTruthy())
    const record = repo.records()[0]
    expect(record.libraryId).toBe(idBefore)
    expect(record.projectName).toBe('New Name')
    expect(record.tags).toEqual(['keep'])
    // The stored bytes really carry the new name.
    expect(new TextDecoder().decode(record.cgnlpBytes)).toContain('New Name')
  })

  it('leaves the row unchanged and reports an error when the DB write fails', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Stay Put' }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Stay Put'))
    repo.setFail('put', 'LIBRARY_WRITE_FAILED')

    fireEvent.click(within(libraryRow('Stay Put')).getByRole('button', { name: '名前変更' }))
    fireEvent.change(within(libraryRow('Stay Put')).getByLabelText('新しいデッキ名'), {
      target: { value: 'Renamed' },
    })
    fireEvent.click(within(libraryRow('Stay Put')).getByRole('button', { name: '名前を保存' }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('保存に失敗'))
    expect(within(deckListRegion()).getByText('Stay Put')).toBeTruthy()
    expect(repo.records()[0].projectName).toBe('Stay Put')
  })
})

describe('Stage 8-4C Blocking — active Library rename & stale CAS (§17)', () => {
  async function openSeeded(name: string): Promise<void> {
    await waitFor(() => within(deckListRegion()).getByText(name))
    fireEvent.click(within(libraryRow(name)).getByRole('button', { name: '編集' }))
    // The initial session is unregistered → the unsaved-deck dialog appears.
    await awaitReplacementDialog()
    await dialogDiscard()
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    nav('← デッキ一覧')
  }

  function submitRename(rowName: string, newName: string): void {
    fireEvent.click(within(libraryRow(rowName)).getByRole('button', { name: '名前変更' }))
    fireEvent.change(within(libraryRow(rowName)).getByLabelText('新しいデッキ名'), {
      target: { value: newName },
    })
    fireEvent.click(within(libraryRow(rowName)).getByRole('button', { name: '名前を保存' }))
  }

  it('Case 1 — a normal active rename renames the record and the open session, keeping the association', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Active A', tags: ['x'] }))
    const { probeRef } = renderApp(repo)
    await openSeeded('Active A')
    expect(within(libraryRow('Active A')).getByTestId('library-active-badge')).toBeTruthy()
    const idBefore = repo.records()[0].libraryId

    submitRename('Active A', 'Active B')

    await waitFor(() => expect(within(deckListRegion()).getByText('Active B')).toBeTruthy())
    expect(screen.getByRole('alert').textContent).toBe('デッキ名を変更しました。')
    expect(repo.records()[0].libraryId).toBe(idBefore)
    expect(repo.records()[0].projectName).toBe('Active B')
    expect(repo.records()[0].tags).toEqual(['x'])
    await waitFor(() => expect(probeRef.current?.project.projectName).toBe('Active B'))
    expect(within(libraryRow('Active B')).getByTestId('library-active-badge')).toBeTruthy()
  })

  it('Case 2 & 3 — a stale CAS drops the association without overwriting newer edits, and a later save is a new entry', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Race A', tags: ['t'] }))
    const { probeRef, forceRef } = renderApp(repo)
    await openSeeded('Race A')
    const sessionA = probeRef.current!

    repo.holdNextPut()
    submitRename('Race A', 'Race Renamed')
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // The current session moves on (its own name change) while the rename's DB
    // write is in flight — nothing on the Deck Library screen can do this now, so
    // drive it directly, exactly as a concurrent edit elsewhere would.
    const renamed = confirmSessionProjectName(sessionA, 'Edited Elsewhere')
    const sessionB = renamed.ok ? renamed.session : sessionA
    forceRef.current(sessionB)
    expect(sessionB).not.toBe(sessionA)

    repo.releasePut()

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('関連付けを解除しました'),
    )
    // The Library record renaming stands; nothing is rolled back.
    expect(repo.records()[0].projectName).toBe('Race Renamed')
    expect(repo.records()[0].tags).toEqual(['t'])
    // The newer session is kept exactly, with its own name, and de-associated.
    await waitFor(() => {
      expect(probeRef.current).toBe(sessionB)
      expect(screen.queryByTestId('library-active-badge')).toBeNull()
    })
    expect(probeRef.current?.project.projectName).toBe('Edited Elsewhere')

    // Case 3 — the next "save to library" is a new entry, not an overwrite.
    await saveToLibrary()
    await waitFor(() => expect(repo.records()).toHaveLength(2))
    // Two distinct entries: the renamed one still stands, plus a brand-new one.
    expect(new Set(repo.records().map((r) => r.libraryId)).size).toBe(2)
    expect(repo.records().some((r) => r.projectName === 'Race Renamed')).toBe(true)
  })

  it('Case 4 — renaming an inactive entry never touches the current session or the active id', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Open A' }))
    repo.seed(await makeLibraryRecord({ name: 'Other B' }))
    const { probeRef } = renderApp(repo)
    await openSeeded('Open A')
    const activeSession = probeRef.current

    submitRename('Other B', 'Other Renamed')

    await waitFor(() => expect(within(deckListRegion()).getByText('Other Renamed')).toBeTruthy())
    expect(probeRef.current).toBe(activeSession)
    expect(within(libraryRow('Open A')).getByTestId('library-active-badge')).toBeTruthy()
  })
})

describe('Stage 8-4C — duplicate (§68)', () => {
  it('creates a new libraryId and a new projectId; the original is untouched', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Source', tags: ['t'] }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Source'))
    const original = repo.records()[0]

    fireEvent.click(within(libraryRow('Source')).getByRole('button', { name: '複製' }))

    await waitFor(() => expect(repo.records()).toHaveLength(2))
    const copy = repo.records().find((r) => r.libraryId !== original.libraryId)!
    expect(copy.projectName).toBe('Source(1)')
    expect(copy.libraryId).not.toBe(original.libraryId)
    expect(copy.projectId).not.toBe(original.projectId)
    expect(copy.tags).toEqual(['t'])
    // Original record is byte-for-byte unchanged.
    expect(repo.records().find((r) => r.libraryId === original.libraryId)).toEqual(original)
    expect(within(deckListRegion()).getByText('Source(1)')).toBeTruthy()
  })
})

describe('Stage 8-4C — delete (§69)', () => {
  it('does nothing on cancel, removes on confirm, and keeps the row on failure', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Doomed' }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Doomed'))

    fireEvent.click(within(libraryRow('Doomed')).getByRole('button', { name: '削除' }))
    expect(repo.records()).toHaveLength(1)

    repo.setFail('delete', 'LIBRARY_DELETE_FAILED')
    confirm.mockReturnValue(true)
    fireEvent.click(within(libraryRow('Doomed')).getByRole('button', { name: '削除' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('削除に失敗'))
    expect(within(deckListRegion()).getByText('Doomed')).toBeTruthy()

    repo.setFail(null)
    fireEvent.click(within(libraryRow('Doomed')).getByRole('button', { name: '削除' }))
    await waitFor(() => expect(within(deckListRegion()).queryByText('Doomed')).toBeNull())
  })

  it('deleting the active deck keeps the session but drops the association', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const repo = createFakeDeckLibrary()
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    await saveToLibrary()
    await waitFor(() => expect(within(deckListRegion()).getByTestId('library-active-badge')).toBeTruthy())
    const savedName = repo.records()[0].projectName
    const sessionAfterSave = probeRef.current

    fireEvent.click(within(libraryRow(savedName)).getByRole('button', { name: '削除' }))

    await waitFor(() => expect(repo.records()).toHaveLength(0))
    expect(probeRef.current).toBe(sessionAfterSave)
    expect(screen.queryByTestId('library-active-badge')).toBeNull()
  })
})

describe('Stage 8-4C — search and tags (§70, §71)', () => {
  it('filters by a case-insensitive deck-name substring', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Dragon Deck' }))
    repo.seed(await makeLibraryRecord({ name: 'Goblin Deck' }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Dragon Deck'))

    fireEvent.change(within(deckListRegion()).getByLabelText('デッキ名で検索'), {
      target: { value: 'dragon' },
    })
    expect(within(deckListRegion()).getByText('Dragon Deck')).toBeTruthy()
    expect(within(deckListRegion()).queryByText('Goblin Deck')).toBeNull()

    fireEvent.change(within(deckListRegion()).getByLabelText('デッキ名で検索'), { target: { value: '' } })
    expect(within(deckListRegion()).getByText('Goblin Deck')).toBeTruthy()
  })

  it('adds a trimmed tag, suppresses duplicates, removes a tag, and filters by tag', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Tagged Deck' }))
    repo.seed(await makeLibraryRecord({ name: 'Plain Deck' }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Tagged Deck'))

    const tagInput = within(libraryRow('Tagged Deck')).getByLabelText('Tagged Deck にタグを追加')
    fireEvent.change(tagInput, { target: { value: '  aggro  ' } })
    fireEvent.keyDown(tagInput, { key: 'Enter' })
    await waitFor(() => expect(within(libraryRow('Tagged Deck')).getByText('aggro')).toBeTruthy())

    // Duplicate is suppressed.
    fireEvent.change(tagInput, { target: { value: 'aggro' } })
    fireEvent.keyDown(tagInput, { key: 'Enter' })
    await waitFor(() => expect(repo.records().find((r) => r.projectName === 'Tagged Deck')?.tags).toEqual(['aggro']))

    // Filter by that tag.
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: 'aggro' }))
    expect(within(deckListRegion()).getByText('Tagged Deck')).toBeTruthy()
    expect(within(deckListRegion()).queryByText('Plain Deck')).toBeNull()
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: 'タグフィルタを解除' }))
    expect(within(deckListRegion()).getByText('Plain Deck')).toBeTruthy()

    // Remove the tag.
    fireEvent.click(within(libraryRow('Tagged Deck')).getByRole('button', { name: 'タグ「aggro」を削除' }))
    await waitFor(() =>
      expect(repo.records().find((r) => r.projectName === 'Tagged Deck')?.tags).toEqual([]),
    )
  })

  it('applies name search AND tag filter together', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Fire Dragon', tags: ['red'] }))
    repo.seed(await makeLibraryRecord({ name: 'Ice Dragon', tags: ['blue'] }))
    repo.seed(await makeLibraryRecord({ name: 'Fire Golem', tags: ['red'] }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Fire Dragon'))

    fireEvent.change(within(deckListRegion()).getByLabelText('デッキ名で検索'), {
      target: { value: 'dragon' },
    })
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: 'red' }))

    expect(within(deckListRegion()).getByText('Fire Dragon')).toBeTruthy()
    expect(within(deckListRegion()).queryByText('Ice Dragon')).toBeNull()
    expect(within(deckListRegion()).queryByText('Fire Golem')).toBeNull()
  })
})

describe('Stage 8-4C UX — Deck Library top is the library browser, not session controls', () => {
  const head = () => deckListRegion().querySelector('.creator-deck-list-head') as HTMLElement
  const draft = () => screen.getByTestId('deck-draft')

  it('Case 1 — the unregistered current deck lives in the list as a "作成中" pseudo-row (no save button)', async () => {
    renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()

    expect(within(head()).queryByRole('button', { name: '編集' })).toBeNull()
    // The pseudo-row only leads back to the deck; saving is on the editing screen.
    expect(within(draft()).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(within(draft()).queryByRole('button', { name: '保存' })).toBeNull()

    // DOM order: the deck-name search precedes the pseudo-row.
    const region = deckListRegion()
    const search = within(region).getByLabelText('デッキ名で検索')
    expect(
      search.compareDocumentPosition(draft()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('Case 2 — save is on the editing toolbar, never on a Library row', async () => {
    const repo = createFakeDeckLibrary()
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()

    // No save affordance anywhere on the Library screen.
    expect(screen.queryByRole('button', { name: '現在のデッキをライブラリに保存' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'ライブラリに追加' })).toBeNull()
    expect(within(deckListRegion()).queryByRole('button', { name: /保存/ })).toBeNull()

    await makeCurrentSessionDirty()
    expect(within(draft()).queryByRole('button', { name: '保存' })).toBeNull()

    // The editing toolbar's "保存" promotes the deck; then the pseudo-row disappears.
    await saveToLibrary()
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    expect(probeRef.current).toBeTruthy()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    const savedName = repo.records()[0].projectName
    expect(within(libraryRow(savedName)).queryByRole('button', { name: '保存' })).toBeNull()
    expect(within(libraryRow(savedName)).getByRole('button', { name: '編集' })).toBeTruthy()
  })

  it('Case 3 — the deck-name search UI is shown', async () => {
    renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()
    expect(within(deckListRegion()).getByLabelText('デッキ名で検索')).toBeTruthy()
  })

  it('Case 4 — the saved-deck list is shown', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Aggro Deck' }))
    repo.seed(await makeLibraryRecord({ name: 'Control Deck' }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Aggro Deck'))
    expect(within(deckListRegion()).getByText('Control Deck')).toBeTruthy()
  })

  it('Case 5 — a new-deck affordance stays (in the header)', async () => {
    renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()
    expect(within(head()).getByRole('button', { name: '新しいデッキ' })).toBeTruthy()
  })

  it('Case 6 — the empty state can still create a new deck', async () => {
    const { probeRef } = renderApp(createFakeDeckLibrary())
    await waitFor(() => expect(screen.getByTestId('deck-library-empty')).toBeTruthy())
    const before = probeRef.current
    fireEvent.click(
      within(screen.getByTestId('deck-library-empty')).getByRole('button', { name: '新しいデッキを作成' }),
    )
    await dialogDiscard()
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    expect(probeRef.current).not.toBe(before)
  })

  it('Case 7 — the active entry is marked (non-visual badge), with no "開いています" text', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Library Deck' }))
    renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Library Deck'))
    fireEvent.click(within(libraryRow('Library Deck')).getByRole('button', { name: '編集' }))
    await dialogDiscard()
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    nav('← デッキ一覧')
    expect(within(libraryRow('Library Deck')).getByTestId('library-active-badge')).toBeTruthy()
    expect(within(deckListRegion()).queryByText('開いています')).toBeNull()
  })
})

describe('Stage 8-4C UX — row selection is separate from the active association (§33–43)', () => {
  const dataSelected = (name: string) => libraryRow(name).getAttribute('data-selected')

  /** Two decks A/B, with the current session opened from (= active to) Deck A. */
  async function seedAB(): Promise<{ repo: FakeDeckLibrary; probeRef: Probe }> {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    const { probeRef } = renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Deck A'))
    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '編集' }))
    await dialogDiscard()
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    nav('← デッキ一覧')
    return { repo, probeRef }
  }

  it('Case 1 — clicking row B selects B; A stays the active (badge) row, session untouched', async () => {
    const { probeRef } = await seedAB()
    const before = probeRef.current

    fireEvent.click(libraryRow('Deck B'))

    expect(dataSelected('Deck B')).toBe('true')
    expect(dataSelected('Deck A')).toBe('false')
    expect(within(libraryRow('Deck A')).getByTestId('library-active-badge')).toBeTruthy()
    expect(within(libraryRow('Deck B')).queryByTestId('library-active-badge')).toBeNull()
    expect(probeRef.current).toBe(before)
  })

  it('Case 2 — when the active row is also the selected row, it shows white bg AND the badge', async () => {
    await seedAB()
    // Coming back from Open, Deck A is auto-selected (seed = activeLibraryId).
    expect(dataSelected('Deck A')).toBe('true')
    expect(within(libraryRow('Deck A')).getByTestId('library-active-badge')).toBeTruthy()
  })

  it('Case 3 — selecting a row does not Open it: no session / mode / dialog', async () => {
    const { probeRef } = await seedAB()
    const before = probeRef.current

    fireEvent.click(libraryRow('Deck B'))

    expect(probeRef.current).toBe(before)
    expect(deckListRegion()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Card list' })).toBeNull()
    expect(replacementDialog()).toBeNull()
    expect(within(libraryRow('Deck A')).getByTestId('library-active-badge')).toBeTruthy()
  })

  it('Case 4 — explicit "開く" on the selected row prompts (dirty), then moves active', async () => {
    const { probeRef } = await seedAB()
    // The session IS registered (Deck A) now; dirtying it makes Open prompt.
    await makeCurrentSessionDirty()

    fireEvent.click(libraryRow('Deck B'))
    fireEvent.click(within(libraryRow('Deck B')).getByRole('button', { name: '編集' }))

    expect(within(await awaitDialog()).getByText(DIALOG_BODY)).toBeTruthy()
    await dialogDiscard()

    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    nav('← デッキ一覧')
    expect(within(libraryRow('Deck B')).getByTestId('library-active-badge')).toBeTruthy()
    expect(dataSelected('Deck B')).toBe('true')
    expect(probeRef.current?.project.projectName).toBe('Deck B')
  })

  it('Case 5 — deleting the selected row clears the selection', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    await seedAB()
    fireEvent.click(libraryRow('Deck B'))
    expect(dataSelected('Deck B')).toBe('true')

    fireEvent.click(within(libraryRow('Deck B')).getByRole('button', { name: '削除' }))

    await waitFor(() => expect(within(deckListRegion()).queryByText('Deck B')).toBeNull())
    expect(dataSelected('Deck A')).toBe('false')
  })

  it('Case 6 — deleting a row that is both active and selected tears down the workspace (Stage 9C-8)', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true))
    const { repo, probeRef } = await seedAB()
    fireEvent.click(libraryRow('Deck A')) // A is active AND selected
    const sessionBefore = probeRef.current

    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '削除' }))

    // Stage 9C-8 — the deleted deck's session is dropped for a fresh one and the
    // workspace closed: no "作成中" ghost, no active badge, and the deck-list is
    // clean (Deck B still present, unselected).
    await waitFor(() => {
      expect(repo.records().some((r) => r.projectName === 'Deck A')).toBe(false)
      expect(probeRef.current).not.toBe(sessionBefore)
    })
    expect(probeRef.current?.dirty).toBe(false)
    expect(screen.queryByTestId('library-active-badge')).toBeNull()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(within(deckListRegion()).getByText('Deck B')).toBeTruthy()
    expect(dataSelected('Deck B')).toBe('false')
  })

  it('Case 7 — a stale active rename drops the association but keeps that row selected', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Race A', tags: ['t'] }))
    const { probeRef, forceRef } = renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Race A'))
    fireEvent.click(within(libraryRow('Race A')).getByRole('button', { name: '編集' }))
    await dialogDiscard()
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    nav('← デッキ一覧')
    const sessionA = probeRef.current!

    repo.holdNextPut()
    fireEvent.click(within(libraryRow('Race A')).getByRole('button', { name: '名前変更' }))
    fireEvent.change(within(libraryRow('Race A')).getByLabelText('新しいデッキ名'), {
      target: { value: 'Race Renamed' },
    })
    fireEvent.click(within(libraryRow('Race A')).getByRole('button', { name: '名前を保存' }))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))

    // Current session moves on while the rename's DB write is held.
    const renamed = confirmSessionProjectName(sessionA, 'Edited Elsewhere')
    const sessionB = renamed.ok ? renamed.session : sessionA
    forceRef.current(sessionB)
    repo.releasePut()

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('関連付けを解除しました'),
    )
    expect(repo.records()[0].projectName).toBe('Race Renamed')
    await waitFor(() => expect(probeRef.current).toBe(sessionB))
    expect(screen.queryByTestId('library-active-badge')).toBeNull()
    await waitFor(() =>
      expect(libraryRow('Race Renamed').getAttribute('data-selected')).toBe('true'),
    )
  })

  it('Case 8 — a row is selectable with the keyboard (Enter / Space)', async () => {
    await seedAB()
    const rowB = libraryRow('Deck B')

    fireEvent.keyDown(rowB, { key: 'Enter' })
    expect(rowB.getAttribute('data-selected')).toBe('true')

    fireEvent.click(libraryRow('Deck A'))
    expect(dataSelected('Deck B')).toBe('false')
    fireEvent.keyDown(libraryRow('Deck B'), { key: ' ' })
    expect(dataSelected('Deck B')).toBe('true')
  })

  it('Case 9 — no Library row carries a save button (saving is on the editing toolbar)', async () => {
    await seedAB()
    expect(within(libraryRow('Deck A')).queryByRole('button', { name: '保存' })).toBeNull()
    expect(within(libraryRow('Deck A')).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(within(deckListRegion()).queryByRole('button', { name: /保存/ })).toBeNull()
  })
})

describe('Stage 8-4C UX — "作成中" pseudo-row + switch warnings (§38–47)', () => {
  const draft = () => screen.getByTestId('deck-draft')

  it('§38 — an unregistered current session shows a pseudo-row with 作成中 / 未保存 / 編集 (no 保存)', async () => {
    const { probeRef } = renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()
    // Give it a confirmed name so the row is not just "（名称未設定のデッキ）".
    await setCurrentProjectName('WIP Deck')

    const row = draft()
    expect(within(row).getByText('WIP Deck')).toBeTruthy()
    expect(within(row).getByTestId('deck-draft-state').textContent).toBe('作成中')
    expect(within(row).getByTestId('deck-draft-unsaved').textContent).toBe('未保存')
    expect(within(row).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(within(row).queryByRole('button', { name: '保存' })).toBeNull()
    // It is not a repository record.
    expect(probeRef.current).toBeTruthy()
  })

  it('§38 — an empty-name current session falls back to （名称未設定のデッキ）', async () => {
    renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()
    await makeCurrentSessionDirty() // start a workspace so the pseudo-row exists
    expect(within(draft()).getByText('（名称未設定のデッキ）')).toBeTruthy()
  })

  it('§39 — the pseudo-row "保存" promotes it: new record, active badge, no more pseudo-row', async () => {
    const repo = createFakeDeckLibrary()
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()

    await saveToLibrary()

    await waitFor(() => expect(repo.records()).toHaveLength(1))
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    const savedName = repo.records()[0].projectName
    expect(within(libraryRow(savedName)).getByTestId('library-active-badge')).toBeTruthy()
    expect(within(libraryRow(savedName)).queryByTestId('deck-draft-unsaved')).toBeNull()
    expect(sessionIsClean()).toBe(true)
    expect(probeRef.current?.dirty).toBe(false)
  })

  it('§40 — the pseudo-row "編集" navigates to the card list without replacing the session', async () => {
    const { probeRef } = renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()
    await makeCurrentSessionDirty() // start a workspace -> pseudo-row exists
    const before = probeRef.current

    fireEvent.click(within(draft()).getByRole('button', { name: '編集' }))

    expect(cardListRegion()).toBeTruthy()
    expect(probeRef.current).toBe(before)
  })

  it('§41 & §45 — New Project with a pseudo-row shows one dialog; Cancel keeps everything', async () => {
    const { probeRef } = renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()
    await makeCurrentSessionDirty() // unregistered AND dirty
    const before = probeRef.current

    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))

    // Exactly one dialog (no double prompt for "unregistered + dirty").
    await awaitReplacementDialog()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(await awaitDialog()).getByText(DIALOG_BODY)).toBeTruthy()
    await dialogCancel()

    expect(replacementDialog()).toBeNull()
    expect(probeRef.current).toBe(before)
    expect(screen.getByTestId('deck-draft')).toBeTruthy()
  })

  it('§42 — New Project with a pseudo-row, "保存しない": a fresh pseudo Project replaces the old one', async () => {
    const { probeRef } = renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()
    await setCurrentProjectName('Old WIP')
    const before = probeRef.current

    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await dialogDiscard()
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    nav('← デッキ一覧')

    expect(probeRef.current).not.toBe(before)
    expect(within(draft()).queryByText('Old WIP')).toBeNull()
    expect(within(draft()).getByText('（名称未設定のデッキ）')).toBeTruthy()
  })

  it('§43 — Library Open with a pseudo-row, cancelled: nothing changes, B is not opened', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    const { probeRef } = renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Deck B'))
    const before = probeRef.current

    fireEvent.click(within(libraryRow('Deck B')).getByRole('button', { name: '編集' }))

    expect(within(await awaitDialog()).getByText(DIALOG_BODY)).toBeTruthy()
    await dialogCancel()
    expect(probeRef.current).toBe(before)
    expect(deckListRegion()).toBeTruthy()
    expect(screen.getByTestId('deck-draft')).toBeTruthy()
    expect(screen.queryByTestId('library-active-badge')).toBeNull()
  })

  it('§44 — Library Open with a pseudo-row, "保存しない": B is adopted and the pseudo-row is gone', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    const { probeRef } = renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Deck B'))

    fireEvent.click(within(libraryRow('Deck B')).getByRole('button', { name: '編集' }))
    await dialogDiscard()

    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    expect(probeRef.current?.project.projectName).toBe('Deck B')
    nav('← デッキ一覧')
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(within(libraryRow('Deck B')).getByTestId('library-active-badge')).toBeTruthy()
  })

  it('§6 & §8 — "保存する" saves to the Library, then switches on success', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Target Deck' }))
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    await setCurrentProjectName('Kept WIP')

    fireEvent.click(within(libraryRow('Target Deck')).getByRole('button', { name: '編集' }))
    await dialogSave()

    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    // The current deck was saved to the Library as a new entry (unregistered), and B adopted.
    expect(repo.records().some((r) => r.projectName === 'Kept WIP')).toBe(true)
    expect(repo.records().some((r) => r.projectName === 'Target Deck')).toBe(true)
    await waitFor(() => expect(probeRef.current?.project.projectName).toBe('Target Deck'))
  })

  it('§10 & §32 — "保存する" that fails aborts the switch and keeps the current deck', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Target Deck' }))
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    const before = probeRef.current

    repo.setFail('put', 'LIBRARY_WRITE_FAILED')
    fireEvent.click(within(libraryRow('Target Deck')).getByRole('button', { name: '編集' }))
    await dialogSave()

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('保存に失敗'))
    expect(deckListRegion()).toBeTruthy()
    expect(probeRef.current).toBe(before)
    expect(probeRef.current?.dirty).toBe(true)
  })

  it('§46 — a registered, clean current deck needs no dialog for New or Open', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Other Deck' }))
    const { probeRef } = renderApp(repo)
    await awaitLibraryReady()

    // Register the current deck and let it settle clean.
    await makeCurrentSessionDirty()
    await saveToLibrary()
    await waitFor(() => expect(repo.records().length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(sessionIsClean()).toBe(true))

    // Open the other seeded deck — registered + clean ⇒ no dialog.
    fireEvent.click(within(libraryRow('Other Deck')).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    expect(replacementDialog()).toBeNull()
    await waitFor(() => expect(probeRef.current?.project.projectName).toBe('Other Deck'))
  })

  it('§47 & §36 — an invalid Library record shows no dialog and keeps the pseudo-row', async () => {
    const repo = createFakeDeckLibrary()
    const good = await makeLibraryRecord({ name: 'Broken' })
    repo.seed({ ...good, cgnlpBytes: new Uint8Array([9, 9, 9]) })
    const { probeRef } = renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Broken'))
    const before = probeRef.current

    fireEvent.click(within(libraryRow('Broken')).getByRole('button', { name: '編集' }))

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('読み込めませんでした'),
    )
    expect(replacementDialog()).toBeNull()
    expect(probeRef.current).toBe(before)
    expect(screen.getByTestId('deck-draft')).toBeTruthy()
  })
})

describe('Stage 9B-4 UX — every saved row shows one 編集 (active navigates, inactive opens)', () => {
  const dataSelected = (name: string) => libraryRow(name).getAttribute('data-selected')
  const rowButton = (name: string, label: string) =>
    within(libraryRow(name)).queryByRole('button', { name: label })

  /** Two decks A/B; the current session is opened from (= active to) Deck A. */
  async function seedAB(): Promise<{ repo: FakeDeckLibrary; probeRef: Probe }> {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    const { probeRef } = renderApp(repo)
    await waitFor(() => within(deckListRegion()).getByText('Deck A'))
    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '編集' }))
    // The initial (unregistered) workspace prompts; switch without saving.
    await dialogDiscard()
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    nav('← デッキ一覧')
    return { repo, probeRef }
  }

  it('Case 1 — the active row has a single 編集, no 保存, and no "開く" / "開いています"', async () => {
    await seedAB()
    expect(within(libraryRow('Deck A')).getByTestId('library-active-badge')).toBeTruthy()
    expect(rowButton('Deck A', '編集')).toBeTruthy()
    expect(rowButton('Deck A', '保存')).toBeNull()
    expect(rowButton('Deck A', '開く')).toBeNull()
    expect(within(deckListRegion()).queryByText('開いています')).toBeNull()
  })

  it('Case 2 — an inactive row shows the same 編集 (no 開く / 保存)', async () => {
    await seedAB()
    expect(rowButton('Deck B', '編集')).toBeTruthy()
    expect(rowButton('Deck B', '開く')).toBeNull()
    expect(rowButton('Deck B', '保存')).toBeNull()
    // rename / duplicate / delete stay on both rows.
    expect(rowButton('Deck B', '名前変更')).toBeTruthy()
    expect(rowButton('Deck B', '複製')).toBeTruthy()
    expect(rowButton('Deck B', '削除')).toBeTruthy()
  })

  it('Case 3 — the active row 編集 navigates to the card list without a replacement', async () => {
    const { probeRef } = await seedAB()
    const before = probeRef.current

    fireEvent.click(within(libraryRow('Deck A')).getByRole('button', { name: '編集' }))

    expect(cardListRegion()).toBeTruthy()
    expect(replacementDialog()).toBeNull()
    expect(probeRef.current).toBe(before)
  })

  it('Case 4 — an inactive row 開く runs the existing replacement flow and moves active', async () => {
    const { probeRef } = await seedAB()

    fireEvent.click(within(libraryRow('Deck B')).getByRole('button', { name: '編集' }))
    // Current (Deck A) is registered + clean, so no dialog here.
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    await waitFor(() => expect(probeRef.current?.project.projectName).toBe('Deck B'))
    nav('← デッキ一覧')
    await waitFor(() =>
      expect(within(libraryRow('Deck B')).getByTestId('library-active-badge')).toBeTruthy(),
    )
    expect(rowButton('Deck B', '編集')).toBeTruthy()
    // Deck A is now inactive but still shows the same single 編集, never 保存.
    expect(rowButton('Deck A', '編集')).toBeTruthy()
    expect(rowButton('Deck A', '開く')).toBeNull()
    expect(rowButton('Deck A', '保存')).toBeNull()
    expect(within(libraryRow('Deck A')).queryByTestId('library-active-badge')).toBeNull()
  })

  it('Case 5 — the pseudo-row keeps only 編集, never 保存 or 開く', async () => {
    renderApp(createFakeDeckLibrary())
    await awaitLibraryReady()
    await makeCurrentSessionDirty()
    const draft = screen.getByTestId('deck-draft')
    expect(within(draft).getByRole('button', { name: '編集' })).toBeTruthy()
    expect(within(draft).queryByRole('button', { name: '保存' })).toBeNull()
    expect(within(draft).queryByRole('button', { name: '開く' })).toBeNull()
  })

  it('Case 6 — selecting active / inactive rows does not change the button rules', async () => {
    await seedAB()

    fireEvent.click(libraryRow('Deck B'))
    expect(dataSelected('Deck B')).toBe('true')
    expect(rowButton('Deck B', '編集')).toBeTruthy()
    expect(rowButton('Deck B', '開く')).toBeNull()

    fireEvent.click(libraryRow('Deck A'))
    expect(dataSelected('Deck A')).toBe('true')
    expect(rowButton('Deck A', '編集')).toBeTruthy()
    expect(rowButton('Deck A', '保存')).toBeNull()
    expect(rowButton('Deck A', '開く')).toBeNull()
  })
})
