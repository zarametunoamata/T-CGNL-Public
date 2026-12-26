/** @vitest-environment jsdom */
/// <reference types="node" />

import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { createFakeDeckLibrary, makeLibraryRecord } from './fakeDeckLibrary'

/**
 * Stage 9B-3 — the deck-name hygiene contract at the `<App>` seam:
 *   §14  a first 保存 that resolves "新規" → "新規(1)" also syncs the *workspace*
 *        name, so the Library row and the editor's デッキ名 never disagree.
 *   §22  the "作成中" pseudo-row shows the workspace's current name before the
 *        save; after the resolved save it disappears and a single real row
 *        carrying only the resolved name remains — no duplicate.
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
const projectRegion = () => screen.getByRole('region', { name: 'Project' })
const deckNameInput = () => within(projectRegion()).getByRole('textbox') as HTMLInputElement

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
const backToList = () =>
  fireEvent.click(screen.getByRole('button', { name: '← デッキ一覧' }))

describe('Stage 9B-3 — first save resolves a colliding deck name', () => {
  it('§14 saving "新規" against a stored "新規" writes 新規(1) and syncs the workspace name', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: '新規' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()

    await startNewDeck()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.change(deckNameInput(), { target: { value: '新規' } })

    toolbarSave()
    await waitFor(() => expect(repo.records()).toHaveLength(2))

    const created = repo.records().find((r) => r.projectName !== '新規')
    expect(created?.projectName).toBe('新規(1)')
    // §14: the editor's own デッキ名 now matches the resolved Library name.
    await waitFor(() => expect(deckNameInput().value).toBe('新規(1)'))
    expect(screen.getByRole('status').textContent).toBe('保存済み')
  })

  it('§22 the pseudo-row shows the pre-save name, then a single resolved row replaces it', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: '新規' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()

    await startNewDeck()
    fireEvent.click(within(cardListRegion()).getByRole('button', { name: 'カードを追加' }))
    fireEvent.change(deckNameInput(), { target: { value: '新規' } })
    fireEvent.blur(deckNameInput()) // confirm the name into the session

    // Before saving: the "作成中" pseudo-row reflects the workspace's current name.
    backToList()
    const draft = screen.getByTestId('deck-draft')
    expect(within(draft).getByText('新規')).toBeTruthy()

    // Save, then come back: pseudo-row gone, exactly one real row named 新規(1),
    // the seeded 新規 untouched, and no duplicate.
    fireEvent.click(within(draft).getByRole('button', { name: '編集' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    toolbarSave()
    await waitFor(() => expect(repo.records()).toHaveLength(2))

    backToList()
    await waitFor(() => expect(screen.queryByTestId('deck-draft')).toBeNull())
    const rows = deckListRegion().querySelector('.creator-library-rows') as HTMLElement
    expect(within(rows).getAllByText('新規(1)')).toHaveLength(1)
    expect(within(rows).getAllByText('新規')).toHaveLength(1)
  })
})
