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
import { createFakeDeckLibrary, makeLibraryRecord } from './fakeDeckLibrary'

/**
 * Stage 9C-8 Fix A — deleting the deck currently open for editing must not leave
 * it behind as an unsaved "作成中" (deck-draft) ghost. The controller clears the
 * association and CreatorApp drops the session + closes the workspace, landing
 * on the Deck Library exactly as at startup. First delete and every later delete
 * follow the same contract; a failed delete changes nothing.
 */

const waitFor: typeof rtlWaitFor = (cb, options) => rtlWaitFor(cb, { timeout: 8000, ...options })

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

const deckListRegion = () => screen.getByRole('region', { name: 'Deck list' })
const cardListRegion = () => screen.getByRole('region', { name: 'Card list' })
const enterCreator = () => fireEvent.click(screen.getByRole('button', { name: 'Deck Creator' }))
const backToPlay = () => fireEvent.click(screen.getByRole('button', { name: 'Core play table' }))
const nav = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const ghost = () => screen.queryByTestId('deck-draft')
const activeBadge = () => screen.queryByTestId('library-active-badge')

function libraryRow(name: string): HTMLElement {
  return within(deckListRegion()).getByText(name).closest('li') as HTMLElement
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
async function openStoredDeck(name: string): Promise<void> {
  fireEvent.click(within(await findRow(name)).getByRole('button', { name: '編集' }))
  await waitFor(() =>
    expect(screen.queryByRole('dialog') !== null || screen.queryByRole('region', { name: 'Card list' }) !== null).toBe(
      true,
    ),
  )
  const dialog = screen.queryByRole('dialog')
  if (dialog) fireEvent.click(within(dialog).getByRole('button', { name: '保存しない' }))
  await waitFor(() => expect(cardListRegion()).toBeTruthy())
}
async function findRow(name: string): Promise<HTMLElement> {
  await waitFor(() => expect(within(deckListRegion()).getByText(name)).toBeTruthy())
  return libraryRow(name)
}
function deleteRow(name: string): void {
  vi.stubGlobal('confirm', vi.fn(() => true))
  fireEvent.click(within(libraryRow(name)).getByRole('button', { name: '削除' }))
}

describe('9C-8 Fix A — no "作成中" ghost after deleting the open deck', () => {
  it('§1 startup → one deck → delete it → gone, no ghost, nothing to guard', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Solo' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Solo')
    nav('← デッキ一覧')

    deleteRow('Solo')

    await waitFor(() => expect(screen.getByTestId('deck-library-empty')).toBeTruthy())
    expect(ghost()).toBeNull()
    expect(activeBadge()).toBeNull()
    expect(within(deckListRegion()).queryByText('Solo')).toBeNull()
    expect(beforeUnloadIsPrevented()).toBe(false)
  })

  it('§2 startup → A/B → delete the active deck A → A gone, no ghost, B remains', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A')
    nav('← デッキ一覧')

    deleteRow('Deck A')

    await waitFor(() => expect(within(deckListRegion()).queryByText('Deck A')).toBeNull())
    expect(ghost()).toBeNull()
    expect(activeBadge()).toBeNull()
    expect(within(deckListRegion()).getByText('Deck B')).toBeTruthy()
  })

  it('§3 deleting a non-active deck B leaves the active deck A untouched', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Deck A' }))
    repo.seed(await makeLibraryRecord({ name: 'Deck B' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Deck A') // A active
    nav('← デッキ一覧')

    deleteRow('Deck B')

    await waitFor(() => expect(within(deckListRegion()).queryByText('Deck B')).toBeNull())
    expect(ghost()).toBeNull()
    // A is still the open/active deck — its workspace was not touched.
    expect(within(libraryRow('Deck A')).getByTestId('library-active-badge')).toBeTruthy()
    nav('編集')
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
  })

  it('§4 the first delete and a later delete follow the same transition', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'One' }))
    repo.seed(await makeLibraryRecord({ name: 'Two' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await awaitLibraryReady()

    // First delete — of the open deck One.
    await openStoredDeck('One')
    nav('← デッキ一覧')
    deleteRow('One')
    await waitFor(() => expect(within(deckListRegion()).queryByText('One')).toBeNull())
    expect(ghost()).toBeNull()
    expect(activeBadge()).toBeNull()

    // Second delete — open Two, delete it, identical outcome.
    await openStoredDeck('Two')
    nav('← デッキ一覧')
    deleteRow('Two')
    await waitFor(() => expect(screen.getByTestId('deck-library-empty')).toBeTruthy())
    expect(ghost()).toBeNull()
    expect(activeBadge()).toBeNull()
    expect(beforeUnloadIsPrevented()).toBe(false)
  })

  it('§5 §8 a Play round-trip (and a fresh mount) never restores the deleted deck', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Gone' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Gone')
    nav('← デッキ一覧')
    deleteRow('Gone')
    await waitFor(() => expect(screen.getByTestId('deck-library-empty')).toBeTruthy())

    backToPlay()
    enterCreator()
    await awaitLibraryReady()
    expect(ghost()).toBeNull()
    expect(screen.getByTestId('deck-library-empty')).toBeTruthy()
    expect(within(deckListRegion()).queryByText('Gone')).toBeNull()
    expect(repo.records()).toHaveLength(0)
  })

  it('§6 after deleting the open deck, "新しいデッキ" starts a clean unrelated workspace', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Old' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Old')
    nav('← デッキ一覧')
    deleteRow('Old')
    await waitFor(() => expect(screen.getByTestId('deck-library-empty')).toBeTruthy())

    // A brand-new deck is genuinely unregistered — its draft row is legitimate,
    // and it carries none of the deleted deck's name.
    fireEvent.click(within(deckListRegion()).getByRole('button', { name: '新しいデッキ' }))
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
    const nameInput = screen.getByRole('textbox', { name: 'デッキ名' }) as HTMLInputElement
    expect(nameInput.value).toBe('')
    nav('← デッキ一覧')
    const draft = screen.getByTestId('deck-draft')
    expect(within(draft).queryByText('Old')).toBeNull()
  })

  it('§7 a failed delete leaves the open deck, its session and the workspace intact', async () => {
    const repo = createFakeDeckLibrary()
    repo.seed(await makeLibraryRecord({ name: 'Keep' }))
    render(<App deckLibraryRepository={repo} />)
    enterCreator()
    await awaitLibraryReady()
    await openStoredDeck('Keep')
    nav('← デッキ一覧')

    repo.setFail('delete', 'LIBRARY_DELETE_FAILED')
    deleteRow('Keep')

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('削除に失敗'))
    expect(within(deckListRegion()).getByText('Keep')).toBeTruthy()
    expect(within(libraryRow('Keep')).getByTestId('library-active-badge')).toBeTruthy()
    expect(ghost()).toBeNull()
    // Still editable — the workspace was untouched.
    nav('編集')
    await waitFor(() => expect(cardListRegion()).toBeTruthy())
  })
})
