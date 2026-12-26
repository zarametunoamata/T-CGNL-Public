/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { createFakeDeckLibrary, makeLibraryRecord } from './fakeDeckLibrary'

/**
 * Stage 9B-2 save-UX追補. Two headline contracts:
 *   1. "保存" = write the deck into the Deck Library. File output is NOT a save.
 *   2. Nothing is "編集中" until the user explicitly starts a deck.
 */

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
const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const actions = () => screen.getByRole('region', { name: 'Actions' })
const probe = () => screen.getByTestId('creator-unsaved')

async function libraryReady(): Promise<void> {
  await waitFor(
    () =>
      expect(
        within(deckListRegion()).queryByTestId('deck-library-empty') !== null ||
          deckListRegion().querySelector('.creator-library-rows') !== null,
      ).toBe(true),
    { timeout: 6000 },
  )
}
async function startNewDeck(): Promise<void> {
  fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
  await waitFor(() => expect(cardListRegion()).toBeTruthy(), { timeout: 6000 })
}
const toolbarSave = () =>
  fireEvent.click(within(actions()).getByRole('button', { name: '保存' }))

describe('Stage 9B-2 — startup has no workspace', () => {
  it('opens on the Deck Library: no auto deck, no pseudo-row, nothing dirty, no beforeunload', async () => {
    render(<App deckLibraryRepository={createFakeDeckLibrary()} />)
    enterCreator()
    await libraryReady()

    expect(deckListRegion()).toBeTruthy()
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Actions' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Project' })).toBeNull()
    expect(probe().getAttribute('data-session-dirty')).toBe('false')
    expect(probe().getAttribute('data-has-unsaved')).toBe('false')

    const evt = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(evt)
    expect(evt.defaultPrevented).toBe(false)
  })

  it('a workspace (and its "作成中" pseudo-row) appears only after 新しいデッキ', async () => {
    render(<App deckLibraryRepository={createFakeDeckLibrary()} />)
    enterCreator()
    await libraryReady()
    expect(screen.queryByTestId('deck-draft')).toBeNull()

    await startNewDeck()
    // The output toolbar is now present, with all three actions.
    expect(within(actions()).getByRole('button', { name: '保存' })).toBeTruthy()
    expect(within(actions()).getByRole('button', { name: '編集用ファイルを出力' })).toBeTruthy()
    expect(within(actions()).getByRole('button', { name: 'プレイ用ファイルを出力' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    expect(screen.getByTestId('deck-draft')).toBeTruthy()
    expect(within(screen.getByTestId('deck-draft')).queryByRole('button', { name: '保存' })).toBeNull()
  })
})

describe('Stage 9B-2 — "保存" writes to the Library; file output does not', () => {
  it('an unregistered deck: 保存 creates a record, associates it, cleans dirty, drops the pseudo-row', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    expect(probe().getAttribute('data-session-dirty')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')

    toolbarSave()
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    await waitFor(() => expect(probe().getAttribute('data-session-dirty')).toBe('false'))
    expect(screen.getByRole('status').textContent).toBe('保存済み')

    fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))
    // No "作成中" pseudo-row AND a real row for the same deck (no duplicate).
    expect(screen.queryByTestId('deck-draft')).toBeNull()
    const name = repo.records()[0].projectName
    expect(within(deckListRegion()).getAllByText(name)).toHaveLength(1)
    expect(within(within(deckListRegion()).getByText(name).closest('li') as HTMLElement).getByTestId('library-active-badge')).toBeTruthy()
  })

  it('a registered deck: a second 保存 updates the same record, no duplicate', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    toolbarSave()
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    const firstId = repo.records()[0].libraryId

    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    await waitFor(() => expect(probe().getAttribute('data-session-dirty')).toBe('true'))
    toolbarSave()
    await waitFor(() => expect(probe().getAttribute('data-session-dirty')).toBe('false'))

    expect(repo.records()).toHaveLength(1)
    expect(repo.records()[0].libraryId).toBe(firstId)
  })

  it('編集用ファイルを出力 saves the unregistered deck to the Library first, then downloads (§41)', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    expect(screen.getByRole('status').textContent).toBe('デッキライブラリに未保存')

    fireEvent.click(within(actions()).getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    // The pre-save created + associated the record and cleaned the session (§21).
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    await waitFor(() => expect(probe().getAttribute('data-session-dirty')).toBe('false'))
    expect(screen.getByRole('status').textContent).toBe('保存済み')
  })

  it('プレイ用ファイルを出力 also saves the deck to the Library first (§39)', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))

    fireEvent.click(within(actions()).getByRole('button', { name: 'プレイ用ファイルを出力' }))
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    await waitFor(() => expect(probe().getAttribute('data-session-dirty')).toBe('false'))
    expect(screen.getByRole('status').textContent).toBe('保存済み')
  })

  it('a registered, clean deck exports with NO extra Library write (§40)', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    toolbarSave()
    await waitFor(() => expect(repo.records()).toHaveLength(1))
    const savedAt = repo.records()[0].updatedAt

    fireEvent.click(within(actions()).getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    // Clean shortcut: still one record, untouched.
    expect(repo.records()).toHaveLength(1)
    expect(repo.records()[0].updatedAt).toBe(savedAt)
  })
})

describe('Stage 9B-2 — imported deck is not auto-saved', () => {
  it('opening a stored deck for edit makes it the active workspace, still unregistered decks stay unregistered', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Stored Deck' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()

    fireEvent.click(
      within(within(deckListRegion()).getByText('Stored Deck').closest('li') as HTMLElement).getByRole(
        'button',
        { name: '編集' },
      ),
    )
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    // Opened from the Library -> registered + clean, so the status reads 保存済み.
    expect(screen.getByRole('status').textContent).toBe('保存済み')
    // No extra record was written.
    expect(repo.records()).toHaveLength(1)
  })
})
