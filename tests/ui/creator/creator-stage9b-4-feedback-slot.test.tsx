/** @vitest-environment jsdom */
/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { Blob as NodeBlob } from 'node:buffer'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../../src/App'
import { createFakeDeckLibrary } from './fakeDeckLibrary'

/**
 * Stage 9B-4 追補 — the feedback area is a permanently-mounted, fixed-height slot.
 * A message showing up or clearing during Save / 出力 must not remove the slot
 * node or change its box, so nothing below it (toolbar, デッキ名, navigation,
 * card list) shifts.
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
const deckList = () => screen.getByRole('region', { name: 'Deck list' })
const cardList = () => screen.getByRole('region', { name: 'Card list' })
const actions = () => screen.getByRole('region', { name: 'Actions' })
const slot = () => screen.getByTestId('creator-feedback-slot')
const addCard = () => fireEvent.click(within(cardList()).getByRole('button', { name: 'カードを追加' }))

async function libraryReady(): Promise<void> {
  await waitFor(
    () =>
      expect(
        within(deckList()).queryByTestId('deck-library-empty') !== null ||
          deckList().querySelector('.creator-library-rows') !== null,
      ).toBe(true),
    { timeout: 6000 },
  )
}
async function startNewDeck(): Promise<void> {
  fireEvent.click(within(deckList()).getByRole('button', { name: '新しいデッキ' }))
  await waitFor(() => expect(cardList()).toBeTruthy())
}
async function saveOnce(repo: ReturnType<typeof createFakeDeckLibrary>): Promise<void> {
  fireEvent.click(within(actions()).getByRole('button', { name: '保存' }))
  await waitFor(() => expect(repo.records().length).toBeGreaterThan(0))
}

describe('Stage 9B-4 — feedback slot is permanent and fixed-size', () => {
  it('the slot node keeps its identity before / during / after a Save', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()

    const before = slot()
    expect(before).toBeTruthy()
    // No message yet: the slot exists but is empty.
    expect(within(before).queryByRole('alert')).toBeNull()

    repo.holdNextPut()
    fireEvent.click(within(actions()).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))
    // Pending: still the exact same node.
    expect(slot()).toBe(before)

    repo.releasePut()
    await waitFor(() => expect(within(slot()).getByRole('alert')).toBeTruthy())
    // Completed: message is now inside — still the same slot node, never re-mounted.
    expect(slot()).toBe(before)
  })

  it('an existing message → the next Save updates the content in place (no slot remove/re-add)', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    await saveOnce(repo)
    await waitFor(() => expect(within(slot()).getByRole('alert')).toBeTruthy())

    const withFirstMessage = slot()
    addCard() // dirty again

    // Trigger the next Save while a message is already on screen.
    repo.holdNextPut()
    fireEvent.click(within(actions()).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(repo.isPutHeld()).toBe(true))
    // The clear-then-work step must NOT have unmounted the slot.
    expect(slot()).toBe(withFirstMessage)

    repo.releasePut()
    await waitFor(() =>
      expect(within(slot()).getByRole('alert').textContent).toContain('保存しました'),
    )
    expect(slot()).toBe(withFirstMessage)
  })

  it('a clean .cgnlp output never removes the slot', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    await saveOnce(repo) // registered + clean now
    const node = slot()

    fireEvent.click(within(actions()).getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() =>
      expect(within(slot()).getByRole('alert').textContent).toContain('編集用ファイルを書き出しました'),
    )
    expect(slot()).toBe(node)
    // No repository write for a clean export, and the slot is intact throughout.
    expect(repo.records()).toHaveLength(1)
  })

  it('a clean .cgnld output never removes the slot', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    await saveOnce(repo)
    const node = slot()

    fireEvent.click(within(actions()).getByRole('button', { name: 'プレイ用ファイルを出力' }))
    // buildPlayableDeck may fail on a nameless card, but pass or fail the slot stays.
    await new Promise((r) => setTimeout(r, 40))
    expect(slot()).toBe(node)
  })

  it('a failed pre-save shows an error in the same slot node, still fixed-size', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    const node = slot()

    repo.setFail('put', 'LIBRARY_WRITE_FAILED')
    fireEvent.click(within(actions()).getByRole('button', { name: '編集用ファイルを出力' }))
    await waitFor(() =>
      expect(within(slot()).getByRole('alert').textContent).toContain('保存に失敗しました'),
    )
    expect(slot()).toBe(node)
    expect(within(slot()).getByRole('alert').className).toContain('creator-feedback')
  })

  it('keeps the role/aria contract: success and error render inside role="alert" with a kind', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()
    addCard()
    await saveOnce(repo)

    const okAlert = within(slot()).getByRole('alert')
    expect(okAlert.getAttribute('data-feedback-kind')).toBe('ok')

    addCard()
    repo.setFail('put', 'LIBRARY_WRITE_FAILED')
    fireEvent.click(within(actions()).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(within(slot()).getByRole('alert').getAttribute('data-feedback-kind')).toBe('error'),
    )
  })

  it('the slot sits between the デッキ名 section and the navigation, always', async () => {
    const repo = createFakeDeckLibrary()
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await libraryReady()
    await startNewDeck()

    const nodes = [...(slot().parentElement as HTMLElement).children]
    const projectIdx = nodes.findIndex((n) => n.getAttribute('aria-label') === 'Project')
    const slotIdx = nodes.indexOf(slot())
    const navIdx = nodes.findIndex((n) => n.querySelector('nav') !== null || n.tagName === 'NAV')
    expect(projectIdx).toBeGreaterThanOrEqual(0)
    expect(slotIdx).toBe(projectIdx + 1)
    if (navIdx >= 0) expect(navIdx).toBeGreaterThan(slotIdx)
  })

  it('the stylesheet reserves a fixed block for the slot (min + max block-size)', () => {
    const css = readFileSync('src/ui/creator/creator.css', 'utf8')
    expect(css).toMatch(/\.creator-feedback-slot\s*\{[^}]*min-block-size:/)
    expect(css).toMatch(/\.creator-feedback-slot\s+\.creator-feedback\s*\{[^}]*max-block-size:/)
    expect(css).toMatch(/\.creator-feedback-slot\s+\.creator-feedback\s*\{[^}]*overflow-y:\s*auto/)
  })
})
